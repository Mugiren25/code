/** Le bot du compte rapide : il lit les prix, applique les règles de elan.ts et suit les trades. Compte fictif, vrais prix. Aucun ordre réel n'est possible ici. */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { dayOf, writeSafe } from "../store.ts";
import { busiest, prepare, type Series } from "./analysis.ts";
import { exam, EXAM_EVERY, FAILED, runStarts, type Book, type Exam, type FullReport } from "./backtest.ts";
import { daily, DAY, despike, FRESH_MS, group, HOUR, INTERVALS, MARKETS, marketOf, merge, SUSPECT, type Candle, type Chart, type Fetcher, type Market, type Quote } from "./data.ts";
import { BIG, look, nameOf, order, RULES, wave, ZONE, type Rules, type Wave } from "./elan.ts";
import { Keep } from "./keep.ts";
import type { News } from "./news.ts";
import { allow, careful, ELAN_LIMITS, newAccount, roll, trips, type Account, type Sized } from "./risk.ts";
import { lines, SLOW_MARKETS, SLOW_START, SlowAccount } from "./slow.ts";
import { eur, errText, num, times } from "./text.ts";
import { closeNow, openR, openTrade, step } from "./trade.ts";

export const START = 10_000;
const MIN = 60_000;
/** Bougies envoyées à la page, et format du backtest gardé sur le disque. */
const SHOWN = 1500, REPORT_VERSION = 4;
/** Trades terminés gardés sur le disque, et heures de prix gardées en mémoire par marché. */
const KEPT = 2000, MEMORY = 100_000;

export type Role = "scanner" | "analyste" | "cerveau" | "risque" | "exécution";
export interface Event { at: number; role: Role; text: string; market?: string; bad?: boolean }
export interface Refusal { at: number; market: string; method: string; dir: 1 | -1; why: string }
interface State extends Account {
  version: 1; paused: boolean;
  /** Jour du dernier signe de vie, et nombre d'arrêts complets. */
  hello: string; stops: number;
  /** Premier jour avec les règles actuelles. */
  since: number;
  /** Valeur affichée du compte au début du jour et de la semaine. Les limites de perte, elles, suivent la valeur prudente. */
  shown: { day: number; week: number };
  /** Début de la dernière bougie examinée, par bot et par marché : « 4h or ». */
  seen: Record<string, number>;
  exam: Exam | null;
  open: Sized[]; closed: Sized[]; refusals: Refusal[];
}
/** Ce que le graphique montre du bot, une valeur par bougie : plus haut et plus bas des 20 bougies d'avant, tendance, bougies d'élan (1 verte, −1 rouge), et ce qui a manqué à chacune (« » si elle ouvre un trade). `both` = ce bot vend aussi. */
export interface Marks { both: boolean; high: (number | null)[]; low: (number | null)[]; trend: (number | null)[]; sign: number[]; miss: (string | null)[] }
/** Une bougie qui vient de finir, pour un bot et un marché. `before` = dernière bougie examinée avant elle. */
interface Fresh { r: Rules; m: Market; w: Wave; q: Quote; before: number | undefined }
/** `lent` = journées de marché du compte lent. */
export type Frame = "1m" | "5m" | "15m" | "1h" | "4h" | "1j" | "lent";
/** `slow` = fichier du compte lent. Sans lui, le bot tourne avec un seul compte. */
export interface BotDeps { fetch: Fetcher; quotes?(): Promise<Map<string, Quote>>; news?(m: Market): Promise<News[]>; path: string; slow?: string; now(): number; notify(t: string): void; log(t: string): void }

export class TradingBot {
  readonly state: State;
  readonly book: Book = new Map();
  readonly events: Event[] = [];
  /** Deuxième compte, sur la page « Compte lent ». null s'il est absent ou illisible. */
  readonly slow: SlowAccount | null = null;
  private slowProblem = "Le compte lent n'est pas installé.";
  private slowFailures = 0;
  private d: BotDeps;
  private keep: Keep<State>;
  private quotes = new Map<string, Quote>();
  /** Marchés reçus à la dernière lecture groupée, et heure de cette lecture. */
  private quoted = new Set<string>();
  private quotedAt = 0;
  /** Dernière lecture des trades ouverts, et dernière demande de bougies d'une heure, par marché. */
  private followed = new Map<string, number>();
  private asked = new Map<string, number>();
  /** Heure jusqu'à laquelle les bougies d'une heure sont complètes, par marché. */
  private known = new Map<string, number>();
  private waves = new Map<string, { from: Series; upTo: number; wave: Wave }>();
  private problems = new Map<string, string>();
  private nextTry = new Map<string, number>();
  private busy = false;
  private suspects = new Map<string, { price: number; at: number }>();
  private blind = new Map<string, number>();
  private blindTold = new Set<string>();
  /** Prix récents pour l'affichage en direct, par marché et taille de bougie. */
  private recent = new Map<string, { at: number; chart: Chart }>();
  private asking = new Map<string, Promise<unknown>>();
  private headlines = new Map<string, { at: number; list: News[] }>();
  private failures = 0;
  /** Vrai quand les prix sont chargés et l'examen passé. */
  ready = false;
  lastTick = 0;
  testing: string | null = null;
  /** Examen pour lequel le test sur le passé a déjà été refait. */
  private renewed = 0;
  report: (FullReport & { at: number }) | null = null;

  constructor(d: BotDeps) {
    this.d = d;
    this.keep = new Keep<State>(d.path, (s) => s.version === 1 && Number.isFinite(s.balance) && Array.isArray(s.open) && Array.isArray(s.closed), d.now, d.log);
    this.state = this.load();
    if (d.slow) try { this.slow = new SlowAccount({ path: d.slow, now: d.now, notify: d.notify, log: d.log, book: this.book, quotes: this.quotes }); } catch (e) { this.slowProblem = errText(e); d.log(`Compte lent arrêté : ${errText(e)}`); }
    try { const x = JSON.parse(readFileSync(this.reportPath, "utf8")); if (x.version === REPORT_VERSION) this.report = x.report; } catch { /* pas encore de backtest */ }
  }
  private get reportPath() { return join(dirname(this.d.path), "backtest.json"); }
  private load(): State {
    const kept = this.keep.load(), now = this.d.now();
    if (!kept) return { version: 1, ...newAccount(START, now), paused: false, hello: "", stops: 0, since: now, shown: { day: START, week: START }, seen: {}, exam: null, open: [], closed: [], refusals: [] };
    const s = kept.state.seen ? kept.state : this.upgrade(kept.state, now);
    if (kept.old) {
      // Les derniers trades peuvent manquer : l'utilisateur vérifie avant de reprendre.
      s.paused = true;
      this.d.notify("⚠️ Le fichier du bot était abîmé. J'ai repris une sauvegarde et mis le bot en pause. Vérifie les derniers trades, puis clique sur Reprendre.");
    }
    return s;
  }
  /** Compte de l'ancienne version. L'argent, l'historique et les trades ouverts restent. Les essais à blanc et l'ancien apprentissage disparaissent, et les preuves repartent de zéro. */
  private upgrade(old: State, now: number): State {
    const { balance, day, week, peak, stopped, paused, hello } = { ...newAccount(old.balance, now), ...old }, real = (l: Sized[]) => l.filter((t) => t.riskEur > 0);
    this.d.notify(`🆕 Nouvelles règles : le bot 4 h et le bot 1 h de la vidéo. Ton compte, ton historique et tes trades ouverts sont gardés. Mise : ${String(ELAN_LIMITS.riskPct).replace(".", ",")} % du compte par trade.`);
    return { version: 1, balance, day, week, peak, stopped, paused, hello: hello ?? "", stops: 0, since: now, shown: { day: day.start, week: week.start }, seen: {}, exam: null, open: real(old.open), closed: real(old.closed), refusals: [] };
  }
  private save() { this.keep.save(this.state); }
  private say(role: Role, text: string, market?: string, bad = false) {
    this.events.unshift({ at: this.d.now(), role, text, ...(market ? { market } : {}), ...(bad ? { bad } : {}) });
    this.events.length = Math.min(this.events.length, 120);
    this.d.log(`[${role}] ${text}`);
  }

  private pnl(t: Sized) {
    const q = this.quotes.get(t.market), m = marketOf(t.market);
    return t.riskEur * (q ? openR(t, m, q.price, q.at) : t.legs.reduce((a, l) => a + l.r, 0));
  }
  /** Solde plus résultat des trades ouverts au dernier prix connu. */
  equity() { return this.state.open.reduce((a, t) => a + this.pnl(t), this.state.balance); }
  /** Valeur prudente, celle que les limites de perte regardent : un gain pas encore encaissé ne compte pas. */
  private value() { return careful(this.state.balance, this.state.open.map((t) => this.pnl(t))); }

  /** Charge l'historique. Un marché en panne n'empêche pas les autres. */
  async start() {
    this.say("scanner", "Je charge les prix passés de chaque marché");
    for (const m of MARKETS) await this.loadHistory(m);
    if (!this.book.size) throw new Error("Aucun prix reçu. Vérifie ta connexion Internet.");
    this.say("scanner", `${this.book.size} marchés sur ${MARKETS.length} prêts`);
    await this.followTrades();
    this.runSlow();
    this.examine(false);
    this.ready = true;
    this.save();
  }
  private async loadHistory(m: Market) {
    const c = await this.get(m, "1h", "max");
    this.asked.set(m.id, this.d.now());
    if (c && c.candles.length > 300 && c.candles.at(-1)!.t >= (this.book.get(m.id)?.c.at(-1)?.t ?? 0)) this.keepHours(m, c, c.candles);
  }
  /** Garde les heures terminées. La dernière arrive parfois un peu après le prix : au bout de 10 minutes, c'est que rien ne s'est échangé pendant cette heure. */
  private keepHours(m: Market, c: Chart, all: Candle[]) {
    const end = Math.floor(c.at / HOUR) * HOUR;
    this.book.set(m.id, prepare(all.slice(-MEMORY)));
    if (all.at(-1)!.t + HOUR === end || c.at - end >= 10 * MIN) this.known.set(m.id, Math.max(this.known.get(m.id) ?? 0, end));
  }
  /** Relit les bougies d'une heure quand le prix entre dans une nouvelle heure, et de toute façon toutes les 30 minutes. */
  private async refresh(m: Market) {
    const now = this.d.now(), had = this.book.get(m.id), known = this.known.get(m.id) ?? 0, due = (this.quotes.get(m.id)?.at ?? 0) >= known + HOUR, age = now - known;
    if (now < (this.nextTry.get(m.id) ?? 0)) return;
    if (!had) { this.nextTry.set(m.id, now + 10 * MIN); return this.loadHistory(m); }
    if (!due && now - (this.asked.get(m.id) ?? 0) < 30 * MIN) return;
    this.asked.set(m.id, now);
    const c = await this.get(m, "1h", age > 25 * DAY ? "max" : age > 4 * DAY ? "1mo" : "5d");
    if (c?.candles.length) this.keepHours(m, c, merge(had.c, c.candles));
    // Heure pas encore complète : nouvel essai dans une minute, puis toutes les 5 minutes.
    if (due && this.known.get(m.id) === known) this.nextTry.set(m.id, now + (age > 1.5 * HOUR ? 5 * MIN : MIN));
  }
  private async get(m: Market, interval: "1m" | "5m" | "1h", range: string): Promise<Chart | null> {
    try {
      const raw = await this.d.fetch(m, interval, range), c = { ...raw, candles: despike(raw.candles, SUSPECT[m.group]) };
      this.accept(m, c, c.candles.at(-1)?.c);
      this.problems.delete(m.id);
      return c;
    } catch (e) {
      if (!this.problems.has(m.id)) this.say("scanner", `${m.name} : ${errText(e)}. Je réessaie.`, m.id, true);
      this.problems.set(m.id, errText(e));
      return null;
    }
  }

  private accept(m: Market, q: Quote, last?: number) {
    this.checkPrice(m, q.price, last);
    const had = this.quotes.get(m.id);
    if (!had || q.at >= had.at) this.quotes.set(m.id, { price: q.price, at: q.at });
  }
  /** Lit tous les prix en une seule demande, si les derniers ont plus de `maxAge` ms. */
  private async readQuotes(maxAge: number) {
    const { quotes } = this.d;
    if (!quotes || this.d.now() - this.quotedAt < maxAge) return;
    if (!this.asking.has("prix")) this.asking.set("prix", quotes().then((all) => {
      this.quoted = new Set(MARKETS.filter((m) => {
        const q = all.get(m.id);
        try { if (q) this.accept(m, q); return q !== undefined; } catch { return false; }
      }).map((m) => m.id));
    }).catch((e) => { this.quoted = new Set(); this.d.log(`${errText(e)}. Je lis les marchés un par un.`); }).finally(() => { this.quotedAt = this.d.now(); this.asking.delete("prix"); }));
    await this.asking.get("prix");
  }
  /** La page est ouverte : les prix sont relus toutes les 15 secondes. */
  watched() { if (this.ready) void this.readQuotes(15_000); }

  /** Un prix très loin du dernier connu est refusé, sauf s'il se confirme pendant 10 minutes. */
  private checkPrice(m: Market, price: number, last?: number) {
    const ref = this.quotes.get(m.id)?.price ?? this.book.get(m.id)?.c.at(-1)?.c ?? last, far = (a: number, b: number, pct: number) => Math.abs(a / b - 1) * 100 > pct, now = this.d.now();
    if (!ref || !far(price, ref, SUSPECT[m.group])) { this.suspects.delete(m.id); return; }
    const s = this.suspects.get(m.id);
    if (s && !far(price, s.price, 5)) { if (now - s.at >= 10 * MIN) { this.suspects.delete(m.id); return; } } else this.suspects.set(m.id, { price, at: now });
    throw new Error("prix aberrant refusé");
  }

  /** L'examen : chaque bot rejoue ses règles sur les 2 dernières années. S'il perd, il n'ouvre plus de trade. Refait chaque semaine, et quand la liste de ses marchés change. */
  examine(force = true) {
    if (!this.book.size) throw new Error("Les prix ne sont pas encore chargés. Réessaie dans une minute.");
    const s = this.state, had = s.exam, now = this.d.now(), left = had?.rows.some((x) => !RULES.some((r) => r.id === x.bot && r.markets.includes(x.market)));
    const fresh = left || RULES.some((r) => r.markets.some((id) => this.book.has(id) && !had?.rows.some((x) => x.bot === r.id && x.market === id)));
    if (!force && had && !fresh && now - had.at < EXAM_EVERY) return;
    s.exam = exam(this.book, now);
    const text = `Examen : ${s.exam.bots.map((b) => `${nameOf(b.bot)} ${b.ok ? "réussi" : "raté, il n'ouvre plus de trade"} (${times(b.normal.r)} la mise en ${b.normal.n} trades, frais compris)`).join(". ")}`;
    this.say("cerveau", text, undefined, s.exam.bots.some((b) => !b.ok)); this.save(); this.d.notify(`🧠 ${text}`);
  }
  /** Refait le test sur le passé après chaque examen : la page reste à jour toute seule. À appeler après `tick`, sans l'attendre : les stops passent avant. */
  async renew() {
    const at = this.state.exam?.at ?? 0;
    if (this.testing !== null || this.renewed === at || (this.report?.at ?? 0) >= at) return;
    this.renewed = at;
    try { await this.backtest(); } catch (e) { this.d.log(`Pas de test sur le passé : ${errText(e)}`); }
  }

  /** À appeler chaque minute. */
  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.readQuotes(50_000);
      // Un marché en panne est relu seul même si son prix est arrivé : c'est ce qui lève l'alerte, ou la confirme.
      for (const m of MARKETS) if (!this.quoted.has(m.id) || this.problems.has(m.id)) await this.watchPrice(m);
      await this.followTrades();
      for (const m of MARKETS) await this.refresh(m);
      this.decide();
      this.runSlow();
      if (this.d.now() - (this.state.exam?.at ?? 0) >= EXAM_EVERY) for (const m of MARKETS) await this.loadHistory(m);
      if (this.book.size) this.examine(false);
      this.watch();
      this.lastTick = this.d.now();
      this.save();
      if (this.failures >= 5) this.d.notify("✅ Le bot refonctionne.");
      this.failures = 0;
    } catch (e) { this.failed(e); } finally { this.busy = false; }
  }
  /** Le compte lent a ses propres pannes : elles n'arrêtent jamais le compte rapide. */
  private runSlow() {
    try { this.slow?.tick(); this.slowFailures = 0; } catch (e) {
      this.d.log(`Compte lent, erreur : ${errText(e)}`);
      if (++this.slowFailures === 5) this.d.notify(`🚨 Le compte lent n'arrive plus à travailler depuis 5 essais : ${errText(e)}`);
    }
  }
  /** Une panne passagère est notée. Au bout de 5 de suite, le téléphone est prévenu. */
  failed(e: unknown) {
    this.d.log(`Erreur : ${errText(e)}`);
    if (++this.failures === 5) this.d.notify(`🚨 Le bot n'arrive plus à travailler depuis 5 essais : ${errText(e)}`);
  }
  /** Prévient si des prix manquent depuis 15 minutes, et donne un signe de vie chaque matin. */
  private watch() {
    const now = this.d.now(), names = (l: Market[]) => l.map((m) => m.name).join(", ");
    for (const m of MARKETS) if (this.problems.has(m.id)) { if (!this.blind.has(m.id)) this.blind.set(m.id, now); } else this.blind.delete(m.id);
    const lost = MARKETS.filter((m) => !this.blindTold.has(m.id) && now - (this.blind.get(m.id) ?? now) >= 15 * MIN), back = MARKETS.filter((m) => this.blindTold.has(m.id) && !this.blind.has(m.id));
    for (const m of lost) this.blindTold.add(m.id);
    for (const m of back) this.blindTold.delete(m.id);
    if (lost.length) this.d.notify(`⚠️ Prix absents depuis 15 minutes : ${names(lost)}. Leurs stops ne sont plus surveillés tant que ça dure.`);
    if (back.length) this.d.notify(`✅ Prix revenus : ${names(back)}.`);
    const d = new Date(now), today = d.toDateString();
    if (d.getHours() < 9 || this.state.hello === today) return;
    this.state.hello = today;
    this.d.notify(`☀️ Le bot tourne. Compte fictif : ${num(this.equity())} €, ${this.state.open.length} trade(s) ouvert(s)${this.state.paused ? ", en pause" : ""}.${this.slow ? ` Compte lent : ${num(this.slow.equity())} €, ${this.slow.state.open.length} trade(s) ouvert(s)${this.slow.state.paused ? ", en pause" : ""}.` : ""} Pas de message demain matin = bot arrêté.`);
  }
  private checkLimits() {
    const s = this.state, { day, week } = s, value = this.value();
    roll(s, value, this.d.now());
    if (s.day !== day) s.shown.day = this.equity();
    if (s.week !== week) s.shown.week = this.equity();
    for (const t of trips(s, value, ELAN_LIMITS)) {
      const text = t === "jour" ? `Perte du jour de ${ELAN_LIMITS.dayLossPct} % atteinte : plus de nouveau trade jusqu'à demain`
        : t === "semaine" ? `Perte de la semaine de ${ELAN_LIMITS.weekLossPct} % atteinte : plus de nouveau trade jusqu'à lundi`
        : `Arrêt complet : le compte a perdu ${ELAN_LIMITS.stopPct} % depuis son plus haut. Tout est fermé et le bot est en pause`;
      this.say("risque", text, undefined, true);
      if (t === "arrêt complet") { s.paused = true; s.stops++; this.closeOpen(); }
      this.save(); this.d.notify(`🛑 ${text}`);
    }
  }

  /** Fait avancer les trades ouverts, y compris sur la période où le bot était éteint. */
  private async followTrades(force = false) {
    const now = this.d.now();
    for (const id of new Set(this.state.open.map((t) => t.market))) {
      const m = marketOf(id), list = this.state.open.filter((t) => t.market === id), last = this.followed.get(id) ?? 0, q = this.quotes.get(id);
      // Marché fermé : une lecture toutes les 10 minutes et à chaque nouvelle heure. Les minutes d'entre-deux sont relues ensuite.
      if (!force && q && now - q.at > 2 * HOUR && now - last < 10 * MIN && Math.floor(now / HOUR) === Math.floor(last / HOUR)) continue;
      const since = Math.min(...list.map((t) => Math.max(t.seen, t.openedAt))), idle = now - since;
      const [interval, range] = idle < 6 * HOUR ? ["1m", "1d"] as const : idle < 25 * DAY ? ["5m", "1mo"] as const : ["1h", "730d"] as const;
      let c = await this.get(m, interval, range);
      // « 1d » ne remonte qu'au début de la journée : on relit plus loin s'il manque des minutes.
      if (c && range === "1d" && (c.candles[0]?.t ?? Infinity) > since + MIN) c = await this.get(m, interval, "5d");
      if (!c) continue;
      this.followed.set(id, now);
      // Le prix avance mais les bougies courtes manquent : les heures terminées prennent le relais, pour ne jamais rater un stop.
      const gone = c.at - since > 15 * MIN && (c.candles.at(-1)?.t ?? 0) < since, bars = gone ? this.book.get(id)?.c ?? [] : c.candles;
      for (const t of list) {
        for (const b of bars) step(t, m, b, gone ? HOUR : INTERVALS[interval]);
        if (t.closedAt !== undefined) this.finish(t, m);
      }
    }
    this.checkLimits();
  }
  private finish(t: Sized, m: Market) {
    const s = this.state, pnl = t.r * t.riskEur;
    if (!s.open.includes(t)) return; // déjà fermé par le bouton « Tout fermer »
    s.open = s.open.filter((x) => x !== t); s.closed.push(t); s.balance += pnl;
    if (s.closed.length > KEPT) s.closed.shift();
    this.save(); // avant tout message : un arrêt brutal ne doit pas effacer un trade annoncé
    const text = `${m.name} fermé (${t.why}, ${nameOf(t.method)}) : ${eur(pnl)}, soit ${times(t.r)} la mise`;
    this.say("exécution", text, m.id, pnl < 0); this.d.notify(`${pnl >= 0 ? "✅" : "❌"} ${text}`);
  }

  /** Un marché retiré d'un bot est encore suivi tant qu'un trade y est ouvert, pour sa sortie. */
  private follows(r: Rules, m: Market) { return r.markets.includes(m.id) || this.state.open.some((t) => t.market === m.id && t.method === r.id); }
  /** Ce qu'un bot voit sur un marché : ses bougies terminées seulement. Recalculé quand une nouvelle heure arrive. */
  private wave(r: Rules, m: Market): Wave | null {
    const from = this.book.get(m.id), upTo = this.known.get(m.id), key = `${r.id} ${m.id}`, had = this.waves.get(key);
    if (!from || upTo === undefined) return null;
    if (had?.from === from && had.upTo === upTo) return had.wave;
    const w = wave(r, from, m.group, upTo);
    this.waves.set(key, { from, upTo, wave: w });
    return w;
  }
  /** Regarde chaque bougie qui vient de finir, une seule fois. D'abord toutes les sorties, puis les entrées, le bot 4 h en premier, comme dans le test sur le passé. */
  private decide() {
    const now = this.d.now(), { seen } = this.state, all: Fresh[] = [];
    for (const r of RULES) for (const m of MARKETS) {
      const w = this.follows(r, m) ? this.wave(r, m) : null, q = this.quotes.get(m.id), last = w?.c.at(-1), key = `${r.id} ${m.id}`, before = seen[key];
      // Il faut un prix d'après la bougie, et récent : au dernier prix avant une fermeture, personne ne pourrait acheter. Elle sera regardée à la réouverture.
      if (!w || !q || !last || last.t <= (before ?? 0) || q.at < last.t + r.size + MIN || now - q.at > FRESH_MS) continue;
      seen[key] = last.t; all.push({ r, m, w, q, before });
    }
    for (const x of all) this.reverse(x);
    for (const x of all) if (x.r.markets.includes(x.m.id)) this.enter(x);
  }
  /** Une bougie d'élan dans l'autre sens, finie après l'entrée, ferme le trade au prix du moment. Celles qui ont fini pendant un arrêt du bot comptent aussi. */
  private reverse({ r, m, w, q }: Fresh) {
    const t = this.state.open.find((x) => x.market === m.id && x.method === r.id);
    if (!t) return;
    for (let i = w.c.length - 1; i >= 0 && w.c[i]!.t + r.size > t.openedAt; i--) if (w.sign[i] === -t.dir) { closeNow(t, m, q.price, q.at, "bougie inverse"); return this.finish(t, m); }
  }
  private enter({ r, m, w, q, before }: Fresh) {
    const s = this.state, i = w.c.length - 1, x = look(r, w, i), mine = (t: Sized) => t.market === m.id && t.method === r.id, color = x && x.dir > 0 ? "verte" : "rouge";
    if (before !== undefined) for (let k = w.c.findIndex((b) => b.t > before); k < i; k++) {
      const y = look(r, w, k), end = w.c[k]!.t + r.size;
      if (y && !y.missing.length && ![...s.open, ...s.closed].some((t) => mine(t) && t.openedAt <= end && (t.closedAt ?? Infinity) >= end)) this.refuse(r, m, y.dir, "signal manqué, le bot était éteint ou sans Internet", end);
    }
    if (!x) return;
    if (x.missing.length) return this.say("analyste", `${m.name}, ${r.name} : bougie d'élan ${color}, mais ${x.missing.join(", ")}`, m.id);
    if (s.open.some(mine)) return;
    const t: Sized = { ...openTrade(order(r, w, i, m.digits), m, q.price, q.at), id: `${m.id}-${q.at}-${r.id}`, riskEur: 0 }, value = this.value();
    const v = s.paused ? { why: "le bot est en pause" } : s.exam?.bots.some((b) => b.bot === r.id && !b.ok) ? { why: FAILED } : allow(s, value, s.open, t, m, ELAN_LIMITS);
    if ("why" in v) return this.refuse(r, m, x.dir, v.why);
    t.riskEur = v.risk; s.open.push(t); this.save();
    const text = `${t.dir > 0 ? "Achat" : "Vente"} ${m.name} à ${num(t.entry, m.digits)}, stop ${num(t.stop, m.digits)}, risque ${num(v.risk)} € (${r.name})`;
    this.say("analyste", `${m.name}, ${r.name} : bougie d'élan ${color}, toutes les conditions sont là`, m.id);
    this.say("risque", `${m.name} accepté : ${num((100 * v.risk) / value)} % du compte en jeu`, m.id);
    this.say("exécution", text, m.id); this.d.notify(`📈 ${text}\n${t.reason}`);
  }
  /** `at` = heure du signal. */
  private refuse(r: Rules, m: Market, dir: 1 | -1, why: string, at = this.d.now()) {
    const { refusals } = this.state;
    refusals.unshift({ at, market: m.id, method: r.id, dir, why }); refusals.length = Math.min(refusals.length, 200);
    this.say("risque", `${m.name} refusé (${r.name}) : ${why}`, m.id, true);
  }

  setPaused(on: boolean) {
    const s = this.state;
    // Reprendre après un arrêt complet est une décision humaine : la limite repart du solde actuel.
    if (!on && s.stopped) { s.stopped = false; s.peak = this.value(); }
    s.paused = on; this.say("cerveau", on ? "Pause : plus de nouveau trade. Les trades ouverts gardent leur stop et leur règle de sortie." : "Reprise des trades"); this.save();
  }
  /** Ferme les trades au dernier prix connu. */
  private closeOpen() {
    for (const t of [...this.state.open]) {
      const m = marketOf(t.market), q = this.quotes.get(t.market);
      if (!q) { this.say("exécution", `${m.name} : prix absent, trade laissé ouvert`, m.id, true); continue; }
      closeNow(t, m, q.price, Math.max(q.at, t.openedAt)); this.finish(t, m);
    }
  }
  async closeAll() {
    this.state.paused = true;
    await this.followTrades(true);
    this.closeOpen();
    this.save();
  }
  /** Rejoue tous les prix connus comme si le bot avait tourné. */
  async backtest() {
    if (!this.ready) throw new Error("Les prix ne sont pas encore chargés. Réessaie dans une minute.");
    if (this.testing !== null) return;
    this.testing = "0 %";
    try {
      this.report = { ...await runStarts(new Map(this.book), START, (p) => { this.testing = `${Math.round(p * 100)} %`; }), at: this.d.now() };
      writeSafe(this.reportPath, JSON.stringify({ version: REPORT_VERSION, report: this.report }));
    } finally { this.testing = null; }
  }

  /** Lit un seul marché, quand la lecture groupée ne l'a pas donné. Un marché fermé est relu toutes les 10 minutes. */
  private async watchPrice(m: Market) {
    const had = this.recent.get(`${m.id} 1m`), now = this.d.now();
    if (!had || now - had.at >= (now - had.chart.at > 2 * HOUR ? 10 * MIN : 50_000)) await this.fresh(m, "1m", 0);
  }
  /** Lit les bougies courtes si celles en mémoire ont plus de `maxAge` ms. Deux demandes en même temps n'en font qu'une. */
  private async fresh(m: Market, interval: "1m" | "5m", maxAge: number): Promise<Chart | null> {
    const key = `${m.id} ${interval}`, had = this.recent.get(key);
    if (had && this.d.now() - had.at < maxAge) return had.chart;
    if (!this.asking.has(key)) this.asking.set(key, this.extend(m, interval, had?.chart.candles ?? [])
      .then((chart) => { if (chart) this.recent.set(key, { at: this.d.now(), chart }); }).finally(() => this.asking.delete(key)));
    await this.asking.get(key);
    return this.recent.get(key)?.chart ?? null;
  }
  /** Ajoute les dernières bougies à celles déjà lues. Première lecture, ou trou depuis la dernière : on remonte plus loin. */
  private async extend(m: Market, interval: "1m" | "5m", old: Candle[]): Promise<Chart | null> {
    const end = old.at(-1)?.t;
    let c = end === undefined ? null : await this.get(m, interval, "1d");
    if (end !== undefined && !c) return null;
    if (end === undefined || (c!.candles[0]?.t ?? Infinity) > end + INTERVALS[interval]) c = await this.get(m, interval, interval === "1m" ? "5d" : "1mo");
    return c && { ...c, candles: merge(old, c.candles).slice(-6000) };
  }
  /** Heures terminées, puis les heures d'après, faites avec les bougies d'une minute. */
  private hours(id: string, now: Candle[]) {
    const done = this.book.get(id)?.c ?? [], end = (done.at(-1)?.t ?? -HOUR) + HOUR;
    return [...done, ...group(now.filter((b) => b.t >= end), HOUR)];
  }
  private async minutes(m: Market, interval: "1m" | "5m") {
    const c = await this.fresh(m, interval, 9000);
    return c ? [...c.candles, ...(c.current ? [c.current] : [])] : [];
  }
  /** Ce que le bot voit sur les bougies `from` à `to`. La bougie en cours a déjà ses lignes, mais jamais de signe. */
  private marks(r: Rules | undefined, m: Market, c: Candle[], from: number, to = c.length): Marks | undefined {
    const w = r && this.wave(r, m), out: Marks = { both: !!r?.both, high: [], low: [], trend: [], sign: [], miss: [] };
    if (!r || !w) return undefined;
    const n = w.c.length, ok = (x: number | undefined) => (x !== undefined && Number.isFinite(x) ? x : null);
    for (let i = from; i < Math.min(to, c.length); i++) {
      const past = i < n || i < ZONE ? [] : c.slice(i - ZONE, i);
      out.high.push(ok(i < n ? w.high[i] : Math.max(...past.map((b) => b.h)))); out.low.push(ok(i < n ? w.low[i] : Math.min(...past.map((b) => b.l))));
      out.trend.push(ok(w.trend[Math.min(i, n - 1)])); out.sign.push(i < n ? w.sign[i]! : 0); out.miss.push(look(r, w, i)?.missing.join(", ") ?? null);
    }
    return out;
  }
  /** Bougies en direct, avec celle en cours. `bot` = ce que voit le bot qui travaille sur ces bougies, `line` = ligne d'achat du compte lent. */
  async liveCandles(id: string, frame: Frame): Promise<{ candles: Candle[]; zone: { from: number; to: number } | null; live: boolean; bot?: Marks; line?: (number | null)[] }> {
    const m = MARKETS.find((x) => x.id === id);
    if (!m) throw new Error("Marché inconnu.");
    const now = await this.minutes(m, frame === "5m" || frame === "15m" ? "5m" : "1m"), base = { zone: busiest(this.book.get(id)?.c ?? []), live: this.d.now() - (this.quotes.get(id)?.at ?? 0) < FRESH_MS };
    if (frame === "1m" || frame === "5m") return { ...base, candles: now.slice(-SHOWN) };
    if (frame === "15m") return { ...base, candles: group(now, 15 * MIN).slice(-SHOWN) };
    const all = this.hours(id, now);
    if (frame === "lent") { const c = daily(all, m.group); return { ...base, candles: c.slice(-SHOWN), line: lines(c).slice(-SHOWN) }; }
    const c = frame === "1h" ? all : group(all, frame === "4h" ? 4 * HOUR : DAY), from = Math.max(0, c.length - SHOWN), bot = this.marks(RULES.find((r) => r.id === frame && this.follows(r, m)), m, c, from);
    return { ...base, candles: c.slice(from), ...(bot ? { bot } : {}) };
  }
  async news(id: string): Promise<News[]> {
    const m = MARKETS.find((x) => x.id === id), had = this.headlines.get(id), now = this.d.now();
    if (!m || !this.d.news) return [];
    if (had && now - had.at < 10 * MIN) return had.list;
    let list = had?.list ?? [], at = now;
    // En cas de panne, on garde l'ancienne liste et on réessaie une minute plus tard.
    try { list = await this.d.news(m); } catch (e) { this.d.log(errText(e)); at = now - 9 * MIN; }
    this.headlines.set(id, { at, list });
    return list;
  }
  /** Variation sur 24 heures, en %. */
  private change(id: string): number | null {
    const q = this.quotes.get(id), c = this.book.get(id)?.c, old = q && c?.findLast((b) => b.t + HOUR <= q.at - DAY);
    return q && old ? (q.price / old.c - 1) * 100 : null;
  }

  private marketList() {
    const now = this.d.now();
    return MARKETS.map((m) => ({ id: m.id, name: m.name, group: m.group, digits: m.digits, change: this.change(m.id), price: this.quotes.get(m.id)?.price ?? null, at: this.quotes.get(m.id)?.at ?? null, open: now - (this.quotes.get(m.id)?.at ?? 0) < FRESH_MS + HOUR, problem: this.problems.get(m.id) ?? null }));
  }
  /** Derniers prix connus, en lecture seule. */
  get prices(): ReadonlyMap<string, Quote> { return this.quotes; }
  /** Cadre du terminal : prix, valeur des deux comptes et leurs arrêts éventuels. */
  shell() {
    const now = this.d.now(), state = (s: Account & { paused: boolean }) => (s.stopped ? "arrêt complet" : s.week.halted ? "arrêt de la semaine" : s.day.halted ? "arrêt du jour" : s.paused ? "en pause" : "");
    const account = (id: string, name: string, s: Account & { paused: boolean }, equity: number, start: number, day: number, open: number) => ({ id, name, equity, start, today: equity - day, open, state: state(s) });
    return { now, ready: this.ready, markets: this.marketList(), accounts: [account("rapide", "Compte rapide", this.state, this.equity(), START, this.state.shown.day, this.state.open.length), ...(this.slow ? [account("lent", "Compte lent", this.slow.state, this.slow.equity(), SLOW_START, this.slow.state.day.start, this.slow.state.open.length)] : [])], slowProblem: this.slow ? null : this.slowProblem };
  }
  /** Écran du compte lent. */
  slowView() {
    const { slow } = this, base = { now: this.d.now(), ready: this.ready };
    return slow ? { ...base, ...slow.view(), markets: this.marketList().filter((m) => SLOW_MARKETS.some((x) => x.id === m.id)).map((m) => ({ ...m, ...slow.wait(m.id) })) } : { ...base, problem: this.slowProblem };
  }
  /** Où en est chaque bot sur chaque marché : ce qu'il attend, ou ce qui a bloqué sa dernière bougie d'élan. */
  private lanes() {
    const now = this.d.now(), { open, exam } = this.state;
    return RULES.flatMap((r) => MARKETS.flatMap((m) => {
      const w = this.follows(r, m) ? this.wave(r, m) : null, n = w?.c.length ?? 0;
      if (!w || n <= ZONE) return [];
      const past = w.c.slice(-ZONE), k = w.sign.findLastIndex((x) => x !== 0), mean = w.trend[n - 1]!, known = Number.isFinite(mean);
      return [{
        bot: r.id, market: m.id, trade: open.find((t) => t.market === m.id && t.method === r.id)?.id ?? null, exam: exam?.rows.find((x) => x.bot === r.id && x.market === m.id)?.normal ?? null,
        /** Prix que la bougie doit dépasser en finissant : celui des 20 bougies d'avant, ou la moyenne de tendance si elle est plus loin. null si le bot ne va pas dans ce sens, ou s'il manque de recul. */
        buy: known ? Math.max(mean, ...past.map((b) => b.h)) : null, sell: known && r.both ? Math.min(mean, ...past.map((b) => b.l)) : null,
        /** Taille voulue du bas au haut, tendance (0 = pas encore connue) et fin de la bougie en cours. */
        need: BIG * w.atr[n - 1]!, trend: known ? Math.sign(w.c[n - 1]!.c - mean) : 0, next: (Math.floor(now / r.size) + 1) * r.size,
        last: k < 0 ? null : { at: w.c[k]!.t + r.size, ...look(r, w, k)! },
      }];
    }));
  }
  view() {
    const s = this.state, now = this.d.now(), equity = this.equity(), days: Record<string, { pnl: number; n: number }> = {}, mine = s.closed.filter((t) => t.openedAt >= s.since);
    for (const t of s.closed) { const d = days[dayOf(t.closedAt!)] ??= { pnl: 0, n: 0 }; d.pnl += t.r * t.riskEur; d.n++; }
    const line = (t: Sized) => { const m = marketOf(t.market), nowR = t.closedAt === undefined ? openR(t, m, this.quotes.get(t.market)?.price ?? t.entry, now) : t.r; return { ...t, name: m.name, digits: m.digits, methodName: nameOf(t.method), nowR, pnl: t.closedAt === undefined ? this.pnl(t) : t.r * t.riskEur }; };
    return {
      now, start: START, balance: s.balance, equity, today: equity - s.shown.day, week: equity - s.shown.week, halted: s.day.halted, weekHalted: s.week.halted, peak: s.peak, stopped: s.stopped, ready: this.ready, lastTick: this.lastTick, testing: this.testing, tested: this.report?.at ?? null, paused: s.paused, limits: ELAN_LIMITS,
      openRisk: s.open.reduce((a, t) => a + t.riskEur, 0), closedCount: s.closed.length, won: s.closed.filter((t) => t.r > 0).length,
      /** Trades ouverts avec les règles actuelles : combien sont finis, leur gain, et la série de pertes en cours. Arrêts complets depuis ces règles. */
      proof: { since: s.since, closed: mine.length, gain: mine.reduce((a, t) => a + t.r * t.riskEur, 0), stops: s.stops, losses: mine.length - 1 - mine.findLastIndex((t) => t.r > 0) },
      rules: RULES.map(({ id, name, size, stopAtr, both, markets }) => ({ id, name, size, stopAtr, both, markets })), lanes: this.lanes(), exam: s.exam,
      markets: this.marketList(), open: s.open.map(line), closed: s.closed.slice(-100).reverse().map(line), days, refusals: s.refusals.slice(0, 30), events: this.events.slice(0, 60),
    };
  }
  /** Bougies autour d'un trade, pour le revoir : celles du bot qui l'a ouvert, ou d'une heure pour un ancien trade. */
  async candles(market: string, tradeId: string): Promise<{ candles: Candle[]; zone: null; bot?: Marks; line?: (number | null)[] }> {
    const late = this.slow?.find(tradeId), t = [...this.state.closed, ...this.state.open].find((x) => x.id === tradeId && x.market === market);
    if (late) return this.slow!.around(late);
    if (!t || t.openedAt < (this.book.get(market)?.c[0]?.t ?? Infinity)) return { candles: [], zone: null };
    const m = marketOf(market), r = RULES.find((x) => x.id === t.method), all = this.hours(market, t.closedAt === undefined ? await this.minutes(m, "1m") : []), c = r ? group(all, r.size) : all, at = (x: number) => c.findLastIndex((b) => b.t <= x);
    const from = Math.max(0, at(t.openedAt) - 60), to = t.closedAt === undefined ? c.length : at(t.closedAt) + 30, bot = this.marks(r, m, c, from, to);
    return { candles: c.slice(from, to), zone: null, ...(bot ? { bot } : {}) };
  }
}
