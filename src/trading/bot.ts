/** Le bot : scanner, analyste, cerveau, risque et exécution. Compte fictif, vrais prix. Aucun ordre réel n'est possible ici. */
import { existsSync, readFileSync } from "node:fs";
import { dayOf, writeSafe } from "../store.ts";
import { busiest, prepare, type Regime } from "./analysis.ts";
import { HOUR, INTERVALS, MARKETS, marketOf, merge, type Candle, type Chart, type Fetcher, type Market } from "./data.ts";
import { learnAll, score, type Book, type Model } from "./learn.ts";
import { methodOf, METHODS, signalAt } from "./methods.ts";
import { closeNow, diagnose, exposure, openR, openTrade, step, type Mistake, type Signal, type Trade } from "./trade.ts";

export const START = 10_000;
export const LIMITS = { riskPct: 1, openRiskPct: 3, dayLossPct: 3, marginPct: 50, minTargetVsCost: 4 };
const LEARN_EVERY = 7 * 24 * HOUR, FRESH_MS = 25 * 60_000, MIN = 60_000;

export type Role = "scanner" | "analyste" | "cerveau" | "risque" | "exécution";
export interface Event { at: number; role: Role; text: string; market?: string; bad?: boolean }
/** `riskEur` = perte prévue au stop. 0 = trade à blanc, sans effet sur le solde. */
export interface BotTrade extends Trade { riskEur: number; mistake?: Mistake | null; reviewed?: boolean }
export interface Refusal { at: number; market: string; method: string; dir: 1 | -1; why: string }
export interface Lesson { at: number; method: string; group: string; text: string; status: string }
interface State {
  version: 1; balance: number; paused: boolean; day: { date: string; start: number; halted: boolean };
  open: BotTrade[]; closed: BotTrade[]; models: Model[]; learnedAt: number; done: Record<string, number>; refusals: Refusal[]; lessons: Lesson[];
}
export interface BotDeps { fetch: Fetcher; path: string; now(): number; notify(t: string): void; log(t: string): void }

const eur = (x: number) => `${x < 0 ? "−" : "+"}${Math.abs(x).toFixed(2)} €`;
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 160);

export class TradingBot {
  readonly state: State;
  readonly book: Book = new Map();
  readonly events: Event[] = [];
  learning: string | null = null;
  private d: BotDeps;
  private quotes = new Map<string, { price: number; at: number }>();
  private problems = new Map<string, string>();
  private nextTry = new Map<string, number>();
  private busy = false;

  constructor(d: BotDeps) {
    this.d = d;
    this.state = this.load();
  }
  private load(): State {
    if (!existsSync(this.d.path)) return { version: 1, balance: START, paused: false, day: { date: dayOf(this.d.now()), start: START, halted: false }, open: [], closed: [], models: [], learnedAt: 0, done: {}, refusals: [], lessons: [] };
    try {
      const s = JSON.parse(readFileSync(this.d.path, "utf8")) as State;
      if (s.version !== 1 || typeof s.balance !== "number" || !Array.isArray(s.open) || !Array.isArray(s.closed)) throw new Error("format inattendu");
      return s;
    } catch (e) { throw new Error(`${this.d.path} est illisible (${errText(e)}). Renomme-le pour repartir de zéro.`); }
  }
  private save() { writeSafe(this.d.path, JSON.stringify(this.state)); }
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
    this.newDay();
    await this.followTrades();
    if (this.d.now() - this.state.learnedAt >= LEARN_EVERY) await this.learn();
    this.save();
  }
  private async loadHistory(m: Market) {
    const c = await this.get(m, "1h", "730d");
    if (c && c.candles.length > 300) this.book.set(m.id, prepare(c.candles));
  }
  private async get(m: Market, interval: "1m" | "5m" | "1h", range: string): Promise<Chart | null> {
    try {
      const c = await this.d.fetch(m, interval, range), had = this.quotes.get(m.id);
      if (!had || c.at >= had.at) this.quotes.set(m.id, { price: c.price, at: c.at });
      this.problems.delete(m.id);
      return c;
    } catch (e) {
      if (!this.problems.has(m.id)) this.say("scanner", `${m.name} : ${errText(e)}. Je réessaie.`, m.id, true);
      this.problems.set(m.id, errText(e));
      return null;
    }
  }

  async learn() {
    if (this.learning !== null) return;
    this.learning = "Préparation";
    try {
      this.say("cerveau", "J'étudie mes erreurs et je teste des corrections");
      const s = this.state, before = s.models;
      const results = (m: string, g: string) => s.closed.filter((t) => t.method === m && marketOf(t.market).group === g && t.why !== "fermé à la main").map((t) => t.r);
      s.models = await learnAll(this.book, before, results, (t) => { this.learning = t; });
      s.learnedAt = this.d.now();
      s.lessons.unshift(...s.models.filter((m) => m.changed || m.note).map((m) => ({ at: s.learnedAt, method: methodOf(m.method).name, group: m.group, text: [m.lesson, m.note].filter(Boolean).join(" "), status: m.status })));
      s.lessons.length = Math.min(s.lessons.length, 200);
      const n = (x: string) => s.models.filter((m) => m.status === x).length;
      const text = `Apprentissage terminé : ${n("validée")} validées, ${n("à l'essai")} à l'essai, ${n("en pause")} en pause`;
      this.say("cerveau", text); this.d.notify(`🧠 ${text}`);
      this.save();
    } finally { this.learning = null; }
  }

  /** À appeler chaque minute. */
  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      this.newDay();
      await this.followTrades();
      const found: { t: BotTrade; model: Model; m: Market }[] = [];
      for (const m of MARKETS) found.push(...await this.scan(m));
      this.decide(found);
      this.review();
      if (this.d.now() - this.state.learnedAt >= LEARN_EVERY) {
        for (const m of MARKETS) await this.loadHistory(m);
        await this.learn();
      }
      this.save();
    } finally { this.busy = false; }
  }
  private newDay() {
    const s = this.state, date = dayOf(this.d.now());
    if (s.day.date !== date) s.day = { date, start: this.equity(), halted: false };
  }
  private checkDay() {
    const d = this.state.day;
    if (d.halted || this.equity() > d.start * (1 - LIMITS.dayLossPct / 100)) return;
    d.halted = true;
    const text = `Perte du jour de ${LIMITS.dayLossPct} % atteinte : plus de nouveau trade jusqu'à demain`;
    this.say("risque", text, undefined, true); this.d.notify(`🛑 ${text}`);
  }

  /** Fait avancer les trades ouverts, y compris sur la période où le bot était éteint. */
  private async followTrades() {
    for (const id of new Set(this.state.open.map((t) => t.market))) {
      const m = marketOf(id), list = this.state.open.filter((t) => t.market === id), idle = this.d.now() - Math.min(...list.map((t) => Math.max(t.seen, t.openedAt)));
      const [interval, range] = idle < 10 * MIN ? ["1m", "1d"] as const : idle < 6 * HOUR ? ["1m", "5d"] as const : idle < 25 * 24 * HOUR ? ["5m", "1mo"] as const : ["1h", "730d"] as const;
      const c = await this.get(m, interval, range);
      if (!c) continue;
      for (const t of list) {
        for (const b of c.candles) step(t, m, b, INTERVALS[interval]);
        if (t.closedAt !== undefined) this.finish(t, m);
      }
    }
    this.checkDay();
  }
  private finish(t: BotTrade, m: Market) {
    const s = this.state, pnl = t.r * t.riskEur;
    if (!s.open.includes(t)) return; // déjà fermé par le bouton « Tout fermer »
    s.open = s.open.filter((x) => x !== t); s.closed.push(t); s.balance += pnl;
    // Seuls les trades à blanc les plus anciens sont oubliés.
    if (s.closed.length > 5000) { const i = s.closed.findIndex((x) => !x.riskEur); s.closed.splice(Math.max(0, i), 1); }
    if (!t.riskEur) return this.say("exécution", `À blanc, ${m.name} fermé (${t.why}) : ${t.r.toFixed(2)} R`, m.id);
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
      const age = now - series.c.at(-1)!.t - 2 * HOUR;
      this.nextTry.set(m.id, now + (age > 30 * MIN ? 5 * MIN : MIN));
      const c = await this.get(m, "1h", age > 4 * 24 * HOUR ? "1mo" : "5d");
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
      if (s.day.halted) { refuse(t, m, "perte maximum du jour atteinte"); continue; }
      if (found.some((x) => x.m === m && x.model.weight && x.t.dir !== t.dir)) { refuse(t, m, "deux méthodes se contredisent", "cerveau"); continue; }
      if (this.live(true).some((x) => x.market === m.id)) { refuse(t, m, "un trade est déjà ouvert sur ce marché"); continue; }
      const equity = this.equity(), wanted = (equity * LIMITS.riskPct * model.weight) / 100, open = this.live(true).reduce((a, x) => a + x.riskEur, 0);
      if (open + wanted > (equity * LIMITS.openRiskPct) / 100) { refuse(t, m, `déjà ${LIMITS.openRiskPct} % du compte en jeu`); continue; }
      const first = t.legs[0]!;
      if (Math.abs(first.target - t.entry) < LIMITS.minTargetVsCost * (first.risk - Math.abs(t.entry - t.stop))) { refuse(t, m, "les frais mangent trop du gain visé"); continue; }
      const used = this.live(true).reduce((a, x) => a + (x.riskEur * exposure(x)) / marketOf(x.market).leverage, 0);
      const room = ((equity * LIMITS.marginPct) / 100 - used) / (exposure(t) / m.leverage), risk = Math.min(wanted, room);
      if (risk < wanted / 4) { refuse(t, m, "pas assez de marge disponible"); continue; }
      t.riskEur = risk; s.open.push(t);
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

  setPaused(on: boolean) { this.state.paused = on; this.say("cerveau", on ? "Pause : plus de nouveau trade. Les stops restent actifs." : "Reprise des trades"); this.save(); }
  /** Ferme les trades au dernier prix et met en pause. */
  async closeAll() {
    this.state.paused = true;
    await this.followTrades();
    for (const t of [...this.state.open]) {
      const m = marketOf(t.market), q = this.quotes.get(t.market);
      if (!q) { this.say("exécution", `${m.name} : prix absent, trade laissé ouvert`, m.id, true); continue; }
      closeNow(t, m, q.price, Math.max(q.at, t.openedAt)); t.reviewed = true; t.mistake = null;
      this.finish(t, m);
    }
    this.save();
  }

  private regimeOf(id: string): Regime | null { return this.book.get(id)?.regime.at(-1) ?? null; }
  view() {
    const s = this.state, now = this.d.now(), real = s.closed.filter((t) => t.riskEur > 0), mistakes: Record<string, number> = {};
    for (const t of s.closed) if (t.mistake) mistakes[t.mistake] = (mistakes[t.mistake] ?? 0) + 1;
    const days: Record<string, { pnl: number; n: number }> = {};
    for (const t of real) { const d = days[dayOf(t.closedAt!)] ??= { pnl: 0, n: 0 }; d.pnl += t.r * t.riskEur; d.n++; }
    const line = (t: BotTrade) => ({ ...t, name: marketOf(t.market).name, digits: marketOf(t.market).digits, methodName: methodOf(t.method).name, pnl: t.closedAt === undefined ? this.pnl(t) : t.r * t.riskEur, nowR: t.closedAt === undefined ? openR(t, marketOf(t.market), this.quotes.get(t.market)?.price ?? t.entry, now) : t.r });
    return {
      now, start: START, balance: s.balance, equity: this.equity(), today: this.equity() - s.day.start, halted: s.day.halted, paused: s.paused, learning: this.learning, learnedAt: s.learnedAt, limits: LIMITS,
      openRisk: this.live(true).reduce((a, t) => a + t.riskEur, 0), closedCount: real.length, won: real.filter((t) => t.r > 0).length, dryCount: s.closed.length - real.length, avgR: score(real.map((t) => t.r)).avg,
      markets: MARKETS.map((m) => ({ id: m.id, name: m.name, group: m.group, digits: m.digits, price: this.quotes.get(m.id)?.price ?? null, at: this.quotes.get(m.id)?.at ?? null, open: now - (this.quotes.get(m.id)?.at ?? 0) < FRESH_MS + HOUR, regime: this.regimeOf(m.id), problem: this.problems.get(m.id) ?? null })),
      open: s.open.map(line), closed: s.closed.slice(-80).reverse().map(line), days, mistakes, refusals: s.refusals.slice(0, 30), refusalCount: s.refusals.length, lessons: s.lessons.slice(0, 30), events: this.events.slice(0, 60),
      methods: METHODS.map((m) => ({ id: m.id, name: m.name, about: m.about })), models: s.models,
    };
  }
  /** Bougies pour le graphique ou pour revoir un trade. */
  candles(market: string, tradeId?: string): { candles: Candle[]; zone: { from: number; to: number } | null } {
    const c = this.book.get(market)?.c ?? [];
    const t = tradeId ? [...this.state.closed, ...this.state.open].find((x) => x.id === tradeId) : undefined;
    if (!t) return { candles: c.slice(-160), zone: busiest(c) };
    const a = c.findLastIndex((b) => b.t <= t.openedAt), b = t.closedAt === undefined ? c.length : c.findLastIndex((x) => x.t <= t.closedAt!);
    return { candles: c.slice(Math.max(0, a - 60), b + 30), zone: busiest(c.slice(0, Math.max(0, a))) };
  }
}
