/** Le bot : scanner, analyste, cerveau, risque et exécution. Compte fictif, vrais prix. Aucun ordre réel n'est possible ici. */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { dayOf, writeSafe } from "../store.ts";
import { busiest, prepare, type Regime } from "./analysis.ts";
import { runStarts, type FullReport } from "./backtest.ts";
import { despike, FRESH_MS, group, HOUR, INTERVALS, MARKETS, marketOf, merge, SUSPECT, type Candle, type Chart, type Fetcher, type Market, type Quote } from "./data.ts";
import { Keep } from "./keep.ts";
import { GROUPS, LEARN_EVERY, learnAll, score, type Book, type Model } from "./learn.ts";
import type { News } from "./news.ts";
import { methodOf, METHODS, signalAt } from "./methods.ts";
import { allow, LIMITS, newAccount, roll, trips, type Account, type Sized } from "./risk.ts";
import { daily, lines, SLOW_START, SlowAccount } from "./slow.ts";
import { eur, errText } from "./text.ts";
import { closeNow, diagnose, openR, openTrade, step, type Mistake, type Signal, type Trade } from "./trade.ts";

export const START = 10_000;
const MIN = 60_000, DAY = 24 * HOUR;
/** Bougies envoyées à la page, et format du backtest gardé sur le disque. */
const SHOWN = 1500, REPORT_VERSION = 3;
/** Trades terminés gardés sur le disque. */
const KEPT = 2000;

export type Role = "scanner" | "analyste" | "cerveau" | "risque" | "exécution";
export interface Event { at: number; role: Role; text: string; market?: string; bad?: boolean }
export interface BotTrade extends Sized { mistake?: Mistake | null; reviewed?: boolean }
export interface Refusal { at: number; market: string; method: string; dir: 1 | -1; why: string }
export interface Lesson { at: number; method: string; group: string; text: string; status: string }
interface State extends Account {
  version: 1; paused: boolean;
  /** Marchés déjà étudiés, jour du dernier signe de vie, premier lancement et nombre d'arrêts complets. */
  studied: string[]; hello: string; since: number; stops: number;
  open: BotTrade[]; closed: BotTrade[]; models: Model[]; learnedAt: number; done: Record<string, number>; refusals: Refusal[]; lessons: Lesson[];
}
/** `lent` = journées de marché du compte lent. */
export type Frame = "1m" | "5m" | "15m" | "1h" | "4h" | "1j" | "lent";
/** `slow` = fichier du compte lent. Sans lui, le bot tourne avec un seul compte. */
export interface BotDeps { fetch: Fetcher; quotes?(): Promise<Map<string, Quote>>; news?(m: Market): Promise<News[]>; path: string; slow?: string; now(): number; notify(t: string): void; log(t: string): void }

export class TradingBot {
  readonly state: State;
  readonly book: Book = new Map();
  readonly events: Event[] = [];
  learning: string | null = null;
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
  /** Vrai quand les prix sont chargés et les méthodes prêtes. */
  ready = false;
  lastTick = 0;
  testing: string | null = null;
  report: (FullReport & { at: number }) | null = null;

  constructor(d: BotDeps) {
    this.d = d;
    this.keep = new Keep<State>(d.path, (s) => s.version === 1 && Number.isFinite(s.balance) && Array.isArray(s.open) && Array.isArray(s.closed) && Array.isArray(s.models), d.now, d.log);
    this.state = this.load();
    if (d.slow) try { this.slow = new SlowAccount({ path: d.slow, now: d.now, notify: d.notify, log: d.log, book: this.book, quotes: this.quotes }); } catch (e) { this.slowProblem = errText(e); d.log(`Compte lent arrêté : ${errText(e)}`); }
    try { const x = JSON.parse(readFileSync(this.reportPath, "utf8")); if (x.version === REPORT_VERSION) this.report = x.report; } catch { /* pas encore de backtest */ }
  }
  private get reportPath() { return join(dirname(this.d.path), "backtest.json"); }
  private load(): State {
    const kept = this.keep.load(), now = this.d.now();
    if (!kept) return { version: 1, ...newAccount(START, now), paused: false, studied: [], hello: "", since: now, stops: 0, open: [], closed: [], models: [], learnedAt: 0, done: {}, refusals: [], lessons: [] };
    const s: State = Object.assign({ ...newAccount(kept.state.balance, now), studied: [], hello: "", since: now, stops: 0 }, kept.state);
    if (kept.old) {
      // Les derniers trades peuvent manquer : l'utilisateur vérifie avant de reprendre.
      s.paused = true;
      this.d.notify("⚠️ Le fichier du bot était abîmé. J'ai repris une sauvegarde et mis le bot en pause. Vérifie les derniers trades, puis clique sur Reprendre.");
    }
    return s;
  }
  private save() { this.keep.save(this.state); }
  private say(role: Role, text: string, market?: string, bad = false) {
    this.events.unshift({ at: this.d.now(), role, text, ...(market ? { market } : {}), ...(bad ? { bad } : {}) });
    this.events.length = Math.min(this.events.length, 120);
    this.d.log(`[${role}] ${text}`);
  }

  /** Solde plus résultat des trades ouverts au dernier prix connu. */
  equity() { return this.state.balance + this.state.open.reduce((a, t) => a + this.pnl(t), 0); }
  private pnl(t: BotTrade) {
    const q = this.quotes.get(t.market), m = marketOf(t.market);
    return t.riskEur * (q ? openR(t, m, q.price, q.at) : t.legs.reduce((a, l) => a + l.r, 0));
  }
  private live(real = false) { return this.state.open.filter((t) => !real || t.riskEur > 0); }

  /** Charge l'historique. Un marché en panne n'empêche pas les autres. */
  async start() {
    this.say("scanner", "Je charge 2 ans de prix pour chaque marché");
    for (const m of MARKETS) await this.loadHistory(m);
    if (!this.book.size) throw new Error("Aucun prix reçu. Vérifie ta connexion Internet.");
    this.say("scanner", `${this.book.size} marchés sur ${MARKETS.length} prêts`);
    await this.followTrades();
    this.runSlow();
    await this.study();
    this.ready = true;
    this.save();
  }
  private async loadHistory(m: Market) {
    const c = await this.get(m, "1h", "730d");
    if (c && c.candles.length > 300 && c.candles.at(-1)!.t >= (this.book.get(m.id)?.c.at(-1)?.t ?? 0)) this.book.set(m.id, prepare(c.candles));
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

  /** Apprend chaque semaine, et dès qu'un marché jamais étudié devient disponible. */
  private async study() {
    const due = this.d.now() - this.state.learnedAt >= LEARN_EVERY, fresh = MARKETS.filter((m) => this.book.has(m.id) && !this.state.studied.includes(m.id));
    if (due) await this.learn(); else if (fresh.length) await this.learn([...new Set(fresh.map((m) => m.group))]);
  }
  async learn(only = GROUPS) {
    if (!this.book.size) throw new Error("Les prix ne sont pas encore chargés. Réessaie dans une minute.");
    if (this.learning !== null) return;
    this.learning = "Préparation";
    try {
      this.say("cerveau", "J'étudie mes erreurs et je teste des corrections");
      const s = this.state, before = s.models;
      const results = (m: string, g: string) => s.closed.filter((t) => t.method === m && marketOf(t.market).group === g && t.why !== "fermé à la main").map((t) => t.r);
      const known = MARKETS.filter((m) => this.book.has(m.id) && only.includes(m.group)).map((m) => m.id);
      s.models = await learnAll(this.book, before, results, (t) => { this.learning = t; }, only);
      if (only.length === GROUPS.length || !s.learnedAt) s.learnedAt = this.d.now();
      s.studied = [...new Set([...s.studied, ...known])];
      s.lessons.unshift(...s.models.filter((m) => only.includes(m.group) && (m.changed || m.note)).map((m) => ({ at: this.d.now(), method: methodOf(m.method).name, group: m.group, text: [m.lesson, m.note].filter(Boolean).join(" "), status: m.status })));
      s.lessons.length = Math.min(s.lessons.length, 200);
      const n = (x: string) => s.models.filter((m) => m.status === x).length;
      const text = `Apprentissage terminé : ${n("validée")} validée${n("validée") > 1 ? "s" : ""}, ${n("à l'essai")} à l'essai, ${n("en pause")} en pause`;
      this.say("cerveau", text); this.save(); this.d.notify(`🧠 ${text}`);
    } finally { this.learning = null; }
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
      const found: { t: BotTrade; model: Model; m: Market }[] = [];
      for (const m of MARKETS) found.push(...await this.scan(m));
      this.decide(found);
      this.review();
      this.runSlow();
      if (this.d.now() - this.state.learnedAt >= LEARN_EVERY) for (const m of MARKETS) await this.loadHistory(m);
      await this.study();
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
    this.d.notify(`☀️ Le bot tourne. Compte fictif : ${this.equity().toFixed(2)} €, ${this.live(true).length} trade(s) ouvert(s)${this.state.paused ? ", en pause" : ""}.${this.slow ? ` Compte lent : ${this.slow.equity().toFixed(2)} €, ${this.slow.state.open.length} trade(s) ouvert(s)${this.slow.state.paused ? ", en pause" : ""}.` : ""} Pas de message demain matin = bot arrêté.`);
  }
  private checkLimits() {
    const s = this.state;
    roll(s, this.equity(), this.d.now());
    for (const t of trips(s, this.equity())) {
      const text = t === "jour" ? `Perte du jour de ${LIMITS.dayLossPct} % atteinte : plus de nouveau trade jusqu'à demain`
        : t === "semaine" ? `Perte de la semaine de ${LIMITS.weekLossPct} % atteinte : plus de nouveau trade jusqu'à lundi`
        : `Arrêt complet : le compte a perdu ${LIMITS.stopPct} % depuis son plus haut. Tout est fermé et le bot est en pause`;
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
      // Marché fermé, ou essais à blanc seulement : une lecture toutes les 10 minutes et à chaque nouvelle heure. Les minutes d'entre-deux sont relues ensuite.
      const calm = !list.some((t) => t.riskEur > 0) || (q !== undefined && now - q.at > 2 * HOUR);
      if (!force && calm && now - last < 10 * MIN && Math.floor(now / HOUR) === Math.floor(last / HOUR)) continue;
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
  private finish(t: BotTrade, m: Market) {
    const s = this.state, pnl = t.r * t.riskEur;
    if (!s.open.includes(t)) return; // déjà fermé par le bouton « Tout fermer »
    s.open = s.open.filter((x) => x !== t); s.closed.push(t); s.balance += pnl;
    // Seuls les trades à blanc les plus anciens sont oubliés.
    if (s.closed.length > KEPT) { const i = s.closed.findIndex((x) => !x.riskEur); s.closed.splice(Math.max(0, i), 1); }
    this.save(); // avant tout message : un arrêt brutal ne doit pas effacer un trade annoncé
    if (!t.riskEur) return this.say("exécution", `À blanc, ${m.name} fermé (${t.why}) : ${t.r > 0 ? "+" : ""}${(100 * t.r).toFixed(0)} % de la somme risquée`, m.id);
    const text = `${m.name} fermé (${t.why}) : ${eur(pnl)}`;
    this.say("exécution", text, m.id, pnl < 0); this.d.notify(`${pnl >= 0 ? "✅" : "❌"} ${text}`);
  }

  /** Cherche une nouvelle bougie terminée, puis demande un avis à chaque méthode. */
  private async scan(m: Market): Promise<{ t: BotTrade; model: Model; m: Market }[]> {
    const now = this.d.now(), s = this.state;
    let series = this.book.get(m.id);
    if (now < (this.nextTry.get(m.id) ?? 0)) return [];
    if (!series) {
      this.nextTry.set(m.id, now + 10 * MIN);
      await this.loadHistory(m); series = this.book.get(m.id);
      if (!series) return [];
    } else if (now >= series.c.at(-1)!.t + 2 * HOUR) {
      // Les prix de certains marchés arrivent en retard ; un marché fermé est relu moins souvent.
      const due = series.c.at(-1)!.t + 2 * HOUR, age = now - due, seen = this.quotes.get(m.id);
      // La bougie attendue n'est pas finie tant que le dernier prix date d'avant sa fin. On demande quand même toutes les 30 minutes.
      if (seen && seen.at < due && now - (this.asked.get(m.id) ?? 0) < 30 * MIN) return [];
      this.asked.set(m.id, now);
      this.nextTry.set(m.id, now + (age > 30 * MIN ? 5 * MIN : MIN));
      const c = await this.get(m, "1h", age > 4 * DAY ? "1mo" : "5d");
      if (!c) return [];
      const all = merge(series.c, c.candles);
      if (all.at(-1)!.t === series.c.at(-1)!.t) return [];
      series = prepare(all.slice(-20_000)); this.book.set(m.id, series);
      this.nextTry.delete(m.id);
    }
    const i = series.c.length - 1, last = series.c[i]!, q = this.quotes.get(m.id)!;
    if (s.done[m.id] === last.t) return [];
    s.done[m.id] = last.t;
    // Marché fermé, ou bot rallumé trop tard : ce signal n'est plus d'actualité.
    if (now - (last.t + HOUR) > FRESH_MS || now - q.at > FRESH_MS) return [];
    const regime = series.regime[i]!;
    this.say("analyste", `${m.name} : marché « ${regime} »`, m.id);
    const out: { t: BotTrade; model: Model; m: Market }[] = [];
    for (const model of s.models.filter((x) => x.group === m.group)) {
      const sig = signalAt(series, i, methodOf(model.method), model.params);
      if (sig) out.push({ t: { ...this.build(sig, m, q.price, now), riskEur: 0 }, model, m });
    }
    return out;
  }
  private build(sig: Signal, m: Market, price: number, now: number): Trade { const t = openTrade(sig, m, price, now); return { ...t, id: `${t.id}-${sig.method}` }; }

  /** Le cerveau classe les signaux, le risque les accepte ou non, l'exécution ouvre. */
  private decide(found: { t: BotTrade; model: Model; m: Market }[]) {
    const s = this.state;
    const refuse = (t: BotTrade, m: Market, why: string, role: Role = "risque") => {
      s.refusals.unshift({ at: this.d.now(), market: m.id, method: t.method, dir: t.dir, why }); s.refusals.length = Math.min(s.refusals.length, 200);
      this.say(role, `${m.name} refusé (${methodOf(t.method).name}) : ${why}`, m.id, true);
    };
    for (const { t, model, m } of [...found].sort((a, b) => b.model.weight * b.model.test.avg - a.model.weight * a.model.test.avg)) {
      if (!model.weight) {
        // À blanc : la méthode continue de s'entraîner sans argent.
        if (!s.paused && !s.open.some((x) => x.market === m.id && x.method === t.method)) { s.open.push(t); this.say("exécution", `À blanc, ${m.name} ${t.dir > 0 ? "acheté" : "vendu"} (${methodOf(t.method).name})`, m.id); }
        continue;
      }
      if (s.paused) { refuse(t, m, "le bot est en pause"); continue; }
      if (found.some((x) => x.m === m && x.model.weight && x.t.dir !== t.dir)) { refuse(t, m, "deux méthodes se contredisent", "cerveau"); continue; }
      const equity = this.equity(), verdict = allow(s, equity, this.live(true), t, m, model.weight);
      if ("why" in verdict) { refuse(t, m, verdict.why); continue; }
      const { risk } = verdict;
      t.riskEur = risk; s.open.push(t); this.save();
      const p = (x: number) => x.toFixed(m.digits);
      const text = `${t.dir > 0 ? "Achat" : "Vente"} ${m.name} à ${p(t.entry)}, stop ${p(t.stop)}, objectif ${t.legs.map((l) => p(l.target)).join(" / ")}, risque ${risk.toFixed(0)} €`;
      this.say("risque", `${m.name} accepté : ${((100 * risk) / equity).toFixed(2)} % du compte en jeu`, m.id);
      this.say("exécution", text, m.id); this.d.notify(`📈 ${text}\n${t.reason}`);
    }
  }

  /** Un jour après, regarde ce qui s'est passé ensuite pour nommer l'erreur. */
  private review() {
    for (const t of this.state.closed.slice(-400)) {
      if (t.reviewed) continue;
      const s = this.book.get(t.market), at = t.closedAt!;
      if (!s) continue;
      const after = s.c.filter((b) => b.t >= at);
      if (after.length < 24) continue;
      const i = s.c.findLastIndex((b) => b.t < at);
      t.mistake = diagnose(t, after, s.regime[Math.max(0, i)]!); t.reviewed = true;
      if (t.mistake && t.riskEur) this.say("cerveau", `Leçon sur ${marketOf(t.market).name} : ${t.mistake}`, t.market);
    }
  }

  setPaused(on: boolean) {
    const s = this.state;
    // Reprendre après un arrêt complet est une décision humaine : la limite repart du solde actuel.
    if (!on && s.stopped) { s.stopped = false; s.peak = this.equity(); }
    s.paused = on; this.say("cerveau", on ? "Pause : plus de nouveau trade. Les stops restent actifs." : "Reprise des trades"); this.save();
  }
  /** Ferme les trades au dernier prix connu. */
  private closeOpen() {
    for (const t of [...this.state.open]) {
      const m = marketOf(t.market), q = this.quotes.get(t.market);
      if (!q) { this.say("exécution", `${m.name} : prix absent, trade laissé ouvert`, m.id, true); continue; }
      closeNow(t, m, q.price, Math.max(q.at, t.openedAt)); t.reviewed = true; t.mistake = null;
      this.finish(t, m);
    }
  }
  async closeAll() {
    this.state.paused = true;
    await this.followTrades(true);
    this.closeOpen();
    this.save();
  }
  /** Rejoue les 2 ans de prix comme si le bot avait tourné. */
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
  /** Bougies en direct, avec celle en cours. `regimes` = type de marché vu par le bot à chaque heure. */
  async liveCandles(id: string, frame: Frame): Promise<{ candles: Candle[]; zone: { from: number; to: number } | null; live: boolean; regimes?: Regime[]; line?: (number | null)[] }> {
    const m = MARKETS.find((x) => x.id === id);
    if (!m) throw new Error("Marché inconnu.");
    const short = await this.fresh(m, frame === "5m" || frame === "15m" ? "5m" : "1m", 9000), now = short ? [...short.candles, ...(short.current ? [short.current] : [])] : [];
    const live = this.d.now() - (this.quotes.get(id)?.at ?? 0) < FRESH_MS, hours = this.book.get(id)?.c ?? [], zone = busiest(hours);
    if (frame === "1m" || frame === "5m") return { candles: now.slice(-SHOWN), zone, live };
    if (frame === "15m") return { candles: group(now, 15 * MIN).slice(-SHOWN), zone, live };
    const end = (hours.at(-1)?.t ?? -HOUR) + HOUR, all = [...hours, ...group(now.filter((b) => b.t >= end), HOUR)];
    if (frame === "1h") {
      const known = this.book.get(id)?.regime ?? [];
      return { candles: all.slice(-SHOWN), zone, live, regimes: all.map((_, i) => known[i] ?? known.at(-1)!).slice(-SHOWN) };
    }
    if (frame === "lent") { const c = daily(all, m.group); return { candles: c.slice(-SHOWN), zone, live, line: lines(c).slice(-SHOWN) }; }
    return { candles: group(all, frame === "4h" ? 4 * HOUR : DAY).slice(-SHOWN), zone, live };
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

  private regimeOf(id: string): Regime | null { return this.book.get(id)?.regime.at(-1) ?? null; }
  private marketList() {
    const now = this.d.now();
    return MARKETS.map((m) => ({ id: m.id, name: m.name, group: m.group, digits: m.digits, change: this.change(m.id), price: this.quotes.get(m.id)?.price ?? null, at: this.quotes.get(m.id)?.at ?? null, open: now - (this.quotes.get(m.id)?.at ?? 0) < FRESH_MS + HOUR, regime: this.regimeOf(m.id), problem: this.problems.get(m.id) ?? null }));
  }
  /** Derniers prix connus, en lecture seule. */
  get prices(): ReadonlyMap<string, Quote> { return this.quotes; }
  /** Cadre du terminal : prix, valeur des deux comptes et leurs arrêts éventuels. */
  shell() {
    const now = this.d.now(), state = (s: Account & { paused: boolean }) => (s.stopped ? "arrêt complet" : s.week.halted ? "arrêt de la semaine" : s.day.halted ? "arrêt du jour" : s.paused ? "en pause" : "");
    const account = (id: string, name: string, s: Account & { paused: boolean }, equity: number, start: number, open: number) => ({ id, name, equity, start, today: equity - s.day.start, open, state: state(s) });
    return { now, ready: this.ready, learning: this.learning, markets: this.marketList(), accounts: [account("rapide", "Compte rapide", this.state, this.equity(), START, this.live(true).length), ...(this.slow ? [account("lent", "Compte lent", this.slow.state, this.slow.equity(), SLOW_START, this.slow.state.open.length)] : [])], slowProblem: this.slow ? null : this.slowProblem };
  }
  /** Écran du compte lent. */
  slowView() {
    const { slow } = this, base = { now: this.d.now(), ready: this.ready };
    return slow ? { ...base, ...slow.view(), markets: this.marketList().map((m) => ({ ...m, ...slow.wait(m.id) })) } : { ...base, problem: this.slowProblem };
  }
  view() {
    const s = this.state, now = this.d.now(), real = s.closed.filter((t) => t.riskEur > 0), mistakes: Record<string, number> = {};
    // Les essais à blanc sont bien plus nombreux : ils ne doivent pas pousser les vrais trades hors de la page.
    const last = [...real.slice(-100), ...s.closed.filter((t) => !t.riskEur).slice(-40)].sort((a, b) => b.closedAt! - a.closedAt!);
    for (const t of s.closed) if (t.mistake) mistakes[t.mistake] = (mistakes[t.mistake] ?? 0) + 1;
    const days: Record<string, { pnl: number; n: number }> = {};
    for (const t of real) { const d = days[dayOf(t.closedAt!)] ??= { pnl: 0, n: 0 }; d.pnl += t.r * t.riskEur; d.n++; }
    const line = (t: BotTrade) => ({ ...t, name: marketOf(t.market).name, digits: marketOf(t.market).digits, methodName: methodOf(t.method).name, pnl: t.closedAt === undefined ? this.pnl(t) : t.r * t.riskEur, nowR: t.closedAt === undefined ? openR(t, marketOf(t.market), this.quotes.get(t.market)?.price ?? t.entry, now) : t.r });
    return {
      now, start: START, balance: s.balance, equity: this.equity(), today: this.equity() - s.day.start, halted: s.day.halted, weekHalted: s.week.halted, week: this.equity() - s.week.start, peak: s.peak, stopped: s.stopped, since: s.since, stops: s.stops, ready: this.ready, lastTick: this.lastTick, testing: this.testing, paused: s.paused, learning: this.learning, learnedAt: s.learnedAt, limits: LIMITS,
      openRisk: this.live(true).reduce((a, t) => a + t.riskEur, 0), closedCount: real.length, won: real.filter((t) => t.r > 0).length, dryCount: s.closed.length - real.length, avgR: score(real.map((t) => t.r)).avg,
      markets: this.marketList(),
      open: s.open.map(line), closed: last.map(line), days, mistakes, refusals: s.refusals.slice(0, 30), refusalCount: s.refusals.length, lessons: s.lessons.slice(0, 30), events: this.events.slice(0, 60),
      methods: METHODS.map((m) => ({ id: m.id, name: m.name, about: m.about })), models: s.models,
    };
  }
  /** Bougies d'une heure autour d'un trade, pour le revoir. */
  candles(market: string, tradeId: string): { candles: Candle[]; zone: { from: number; to: number } | null; line?: (number | null)[] } {
    const late = this.slow?.find(tradeId);
    if (late) return this.slow!.around(late);
    const c = this.book.get(market)?.c ?? [];
    const t = [...this.state.closed, ...this.state.open].find((x) => x.id === tradeId);
    if (!t) return { candles: [], zone: null };
    const a = c.findLastIndex((b) => b.t <= t.openedAt), b = t.closedAt === undefined ? c.length : c.findLastIndex((x) => x.t <= t.closedAt!);
    return { candles: c.slice(Math.max(0, a - 60), b + 30), zone: busiest(c.slice(0, Math.max(0, a))) };
  }
}
