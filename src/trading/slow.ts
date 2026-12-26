/** Compte lent : la « Cassure » sur des journées entières, à l'achat seulement et sans levier. Deuxième compte fictif, séparé du premier. Il lit les prix déjà chargés et ne demande rien au réseau. */
import { prepare, type Series } from "./analysis.ts";
import { FRESH_MS, HOUR, MARKETS, type Candle, type Group, type Market, type Quote } from "./data.ts";
import { Keep } from "./keep.ts";
import { methodOf, signalAt, type Params } from "./methods.ts";
import { allow, LIMITS, newAccount, roll, trips, type Account, type Sized } from "./risk.ts";
import { eur } from "./text.ts";
import { closeNow, openR, openTrade, step, type Signal } from "./trade.ts";

export const SLOW_START = 10_000;
/** Le réglage le plus proche de la moyenne des 8 testés sur 25 ans, et non le meilleur. */
export const SLOW_PARAMS: Params = { stopAtr: 1.5, targetR: 1.5, strict: false, skip: [] };
/** Sans levier, donc presque sans frais de nuit. Le contrat de pétrole de Yahoo cache environ 7 % de frais par an : ils sont ajoutés. */
export const SLOW_MARKETS: Market[] = MARKETS.map((m) => ({ ...m, leverage: 1, yearlyPct: m.id === "petrole" ? 7.5 : 0.5 }));
const slowMarket = (id: string) => SLOW_MARKETS.find((m) => m.id === id)!;
/** Durée maximum d'un trade, et zone regardée par la « Cassure », en journées. */
const HOLD_DAYS = 72, ZONE = 48;
const DAY = 24 * HOUR, WHY: Record<string, string> = { "pas assez de marge disponible": "la moitié du compte est déjà investie" };

/** Regroupe des bougies d'une heure en journées de marché, de 22 h à 22 h UTC : cette heure tombe dans la pause quotidienne des marchés américains, été comme hiver. Les heures du week-end comptent avec lundi, sauf pour les cryptos. */
export function daily(c: Candle[], group: Group): Candle[] {
  const out: Candle[] = [];
  for (const b of c) {
    let t = Math.floor((b.t + 2 * HOUR) / DAY) * DAY - 2 * HOUR;
    const end = new Date(t + DAY).getUTCDay();
    if (group !== "crypto" && (end === 6 || end === 0)) t += (end === 6 ? 2 : 1) * DAY;
    const p = out.at(-1);
    if (p?.t === t) { p.h = Math.max(p.h, b.h); p.l = Math.min(p.l, b.l); p.c = b.c; p.v += b.v; } else out.push({ ...b, t });
  }
  return out;
}
/** Ligne d'achat de chaque journée : le plus haut des 48 journées d'avant. */
export const lines = (c: Candle[]): (number | null)[] => c.map((_, i) => (i < ZONE ? null : Math.max(...c.slice(i - ZONE, i).map((b) => b.h))));

interface State extends Account {
  version: 1; paused: boolean; since: number; stops: number;
  /** Début de la dernière journée examinée, par marché. */
  seen: Record<string, number>;
  open: Sized[]; closed: Sized[]; refusals: { at: number; market: string; dir: 1; why: string }[]; events: { at: number; text: string; bad?: boolean }[];
}
export interface SlowDeps { path: string; now(): number; notify(t: string): void; log(t: string): void; book: ReadonlyMap<string, Series>; quotes: ReadonlyMap<string, Quote> }

export class SlowAccount {
  readonly state: State;
  private d: SlowDeps;
  private keep: Keep<State>;
  /** Journées de chaque marché, refaites seulement quand une nouvelle heure arrive. */
  private cache = new Map<string, { from: Series; done: Series }>();

  constructor(d: SlowDeps) {
    this.d = d;
    this.keep = new Keep<State>(d.path, (s) => s.version === 1 && Number.isFinite(s.balance) && Array.isArray(s.open) && Array.isArray(s.closed), d.now, d.log);
    const kept = this.keep.load();
    this.state = kept?.state ?? { version: 1, ...newAccount(SLOW_START, d.now()), paused: false, since: d.now(), stops: 0, seen: {}, open: [], closed: [], refusals: [], events: [] };
    if (!kept?.old) return;
    this.state.paused = true;
    d.notify("⚠️ Compte lent : son fichier était abîmé. J'ai repris une sauvegarde et mis ce compte en pause. Vérifie les derniers trades, puis clique sur Reprendre.");
  }
  private save() { this.keep.save(this.state); }
  private say(text: string, bad = false) {
    const { events } = this.state;
    events.unshift({ at: this.d.now(), text, ...(bad ? { bad } : {}) }); events.length = Math.min(events.length, 60);
    this.d.log(`[compte lent] ${text}`);
  }

  equity() { return this.state.balance + this.state.open.reduce((a, t) => a + t.riskEur * this.nowR(t), 0); }
  private nowR(t: Sized) {
    const q = this.d.quotes.get(t.market);
    return t.closedAt !== undefined ? t.r : q ? openR(t, slowMarket(t.market), q.price, q.at) : 0;
  }

  /** À appeler après chaque lecture des prix. */
  tick() {
    this.follow();
    this.limits();
    for (const m of SLOW_MARKETS) this.decide(m);
    this.save();
  }
  /** Fait avancer les trades ouverts avec les heures terminées, y compris celles où le bot était éteint. */
  private follow() {
    for (const t of [...this.state.open]) {
      const m = slowMarket(t.market), c = this.d.book.get(t.market)?.c ?? [];
      // L'heure de l'achat a commencé avant lui : son ouverture est remplacée par le prix d'achat.
      for (const b of c.slice(c.findLastIndex((x) => x.t <= t.seen) + 1)) step(t, m, b.t < t.openedAt ? { ...b, o: t.entry } : b, HOUR);
      if (t.closedAt !== undefined) this.finish(t, m);
    }
  }
  private finish(t: Sized, m: Market) {
    const s = this.state, pnl = t.r * t.riskEur, text = `${m.name} fermé (${t.why}) : ${eur(pnl)}`;
    s.open = s.open.filter((x) => x !== t); s.closed.push(t); s.balance += pnl;
    this.say(text, pnl < 0); this.save(); this.d.notify(`${pnl >= 0 ? "✅" : "❌"} Compte lent : ${text}`);
  }
  private limits() {
    const s = this.state;
    roll(s, this.equity(), this.d.now());
    for (const t of trips(s, this.equity())) {
      const text = t === "jour" ? `perte du jour de ${LIMITS.dayLossPct} % atteinte, plus de nouvel achat jusqu'à demain`
        : t === "semaine" ? `perte de la semaine de ${LIMITS.weekLossPct} % atteinte, plus de nouvel achat jusqu'à lundi`
        : `arrêt complet, le compte a perdu ${LIMITS.stopPct} % depuis son plus haut. Tout est fermé et ce compte est en pause`;
      this.say(text, true);
      if (t === "arrêt complet") { s.paused = true; s.stops++; this.closeOpen(); }
      this.save(); this.d.notify(`🛑 Compte lent : ${text}`);
    }
  }

  /** Journées terminées : toutes, sauf la dernière commencée. */
  private done(m: Market): Series | null {
    const from = this.d.book.get(m.id), had = this.cache.get(m.id);
    if (!from) return null;
    if (had?.from === from) return had.done;
    const done = prepare(daily(from.c, m.group).slice(0, -1));
    this.cache.set(m.id, { from, done });
    return done;
  }
  private signal(s: Series, i: number, m: Market): Signal | null {
    const g = signalAt(s, i, methodOf("cassure"), SLOW_PARAMS), p = (x: number) => x.toFixed(m.digits);
    if (!g || g.dir < 0) return null;
    return { ...g, holdHours: HOLD_DAYS * 24, reason: `Journée du ${this.date(s.c[i]!.t)} finie à ${p(s.c[i]!.c)}, au-dessus du plus haut des ${ZONE} journées d'avant (${p(lines(s.c.slice(0, i + 1)).at(-1)!)})` };
  }
  /** Jour où finit la journée commencée à `t`. */
  private date(t: number) { return new Date(t + DAY).toLocaleDateString("fr-FR", { timeZone: "UTC", day: "2-digit", month: "2-digit" }); }

  /** Regarde la dernière journée terminée, une seule fois par marché. L'achat se fait juste après une heure terminée, marché ouvert : si le bot était éteint, il reste possible jusqu'à la fin de la journée suivante. */
  private decide(m: Market) {
    const s = this.state, now = this.d.now(), q = this.d.quotes.get(m.id), last = this.d.book.get(m.id)?.c.at(-1), done = this.done(m), before = s.seen[m.id];
    if (!q || !last || !done || now - (last.t + HOUR) > FRESH_MS || now - q.at > FRESH_MS) return;
    const i = done.c.length - 1, day = done.c[i];
    if (!day || day.t <= (before ?? 0)) return;
    s.seen[m.id] = day.t;
    for (let k = i - 1; before !== undefined && k >= 0 && done.c[k]!.t > before; k--) if (this.signal(done, k, m)) this.refuse(m, `signal du ${this.date(done.c[k]!.t)} manqué, le bot était éteint`);
    const sig = this.signal(done, i, m);
    if (!sig || s.open.some((t) => t.market === m.id)) return;
    if (s.paused) return this.refuse(m, "le compte est en pause");
    // L'heure en cours sera relue en entier : le trade est suivi dès son achat.
    const t: Sized = { ...openTrade(sig, m, q.price, now), id: `lent-${m.id}-${now}`, seen: last.t, riskEur: 0 }, v = allow(s, this.equity(), s.open, t, m, 1, slowMarket);
    if ("why" in v) return this.refuse(m, WHY[v.why] ?? v.why);
    t.riskEur = v.risk; s.open.push(t);
    const p = (x: number) => x.toFixed(m.digits), text = `achat ${m.name} à ${p(t.entry)}, stop ${p(t.stop)}, objectif ${p(t.legs[0]!.target)}, risque ${v.risk.toFixed(0)} €, ${this.value(t).toFixed(0)} € investis`;
    this.say(text); this.save(); this.d.notify(`📈 Compte lent : ${text}\n${t.reason}`);
  }
  private refuse(m: Market, why: string) {
    const { refusals } = this.state;
    refusals.unshift({ at: this.d.now(), market: m.id, dir: 1, why }); refusals.length = Math.min(refusals.length, 200);
    this.say(`${m.name} pas acheté : ${why}`, true);
  }
  /** Somme investie à l'achat. */
  private value(t: Sized) { const l = t.legs[0]!; return (t.riskEur * l.price) / l.risk; }

  setPaused(on: boolean) {
    const s = this.state;
    // Reprendre après un arrêt complet est une décision humaine : la limite repart du solde actuel.
    if (!on && s.stopped) { s.stopped = false; s.peak = this.equity(); }
    s.paused = on; this.say(on ? "Pause : plus de nouvel achat. Les stops restent actifs." : "Reprise des achats"); this.save();
  }
  /** Ferme les trades au dernier prix connu. */
  private closeOpen() {
    for (const t of [...this.state.open]) {
      const m = slowMarket(t.market), q = this.d.quotes.get(t.market);
      if (!q) { this.say(`${m.name} : prix absent, trade laissé ouvert`, true); continue; }
      closeNow(t, m, q.price, Math.max(q.at, t.openedAt)); this.finish(t, m);
    }
  }
  closeAll() { this.state.paused = true; this.follow(); this.closeOpen(); this.say("Tout est fermé et ce compte est en pause"); this.save(); }

  /** Où en est un marché : sa ligne d'achat du jour, et ce qu'il manque pour l'atteindre, en %. */
  wait(id: string) {
    const zone = this.done(slowMarket(id))?.c.slice(-ZONE) ?? [], price = this.d.quotes.get(id)?.price, line = zone.length === ZONE ? Math.max(...zone.map((b) => b.h)) : null;
    return { line, gap: line !== null && price ? (line / price - 1) * 100 : null, held: this.state.open.some((t) => t.market === id) };
  }
  view() {
    const s = this.state, equity = this.equity();
    const line = (t: Sized) => { const m = slowMarket(t.market), nowR = this.nowR(t); return { ...t, name: m.name, digits: m.digits, methodName: "Cassure lente", nowR, pnl: nowR * t.riskEur, invested: this.value(t) }; };
    return {
      start: SLOW_START, balance: s.balance, equity, today: equity - s.day.start, halted: s.day.halted, week: equity - s.week.start, weekHalted: s.week.halted, peak: s.peak, stopped: s.stopped, stops: s.stops, since: s.since, paused: s.paused, limits: LIMITS,
      invested: s.open.reduce((a, t) => a + this.value(t), 0), openRisk: s.open.reduce((a, t) => a + t.riskEur, 0), closedCount: s.closed.length, won: s.closed.filter((t) => t.r > 0).length,
      open: s.open.map(line), closed: s.closed.slice(-100).reverse().map(line), refusals: s.refusals.slice(0, 30), events: s.events,
    };
  }
  find(id: string) { return [...this.state.open, ...this.state.closed].find((t) => t.id === id); }
  /** Journées autour d'un trade, pour le revoir. */
  around(t: Sized) {
    const c = daily(this.d.book.get(t.market)?.c ?? [], slowMarket(t.market).group), l = lines(c), at = (x: number) => c.findLastIndex((b) => b.t <= x);
    const from = Math.max(0, at(t.openedAt) - 60), to = t.closedAt === undefined ? c.length : at(t.closedAt) + 15;
    return { candles: c.slice(from, to), line: l.slice(from, to), zone: null };
  }
}
