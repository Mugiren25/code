/** Backtest du bot entier : un seul compte, tous les marchés, les mêmes règles de risque qu'en démo.
 * Toutes les 4 semaines, le bot réapprend avec le passé seulement, puis trade les 4 semaines suivantes qu'il n'a jamais vues. */
import type { Series } from "./analysis.ts";
import { HOUR, MARKETS, marketOf, type Group } from "./data.ts";
import { learnAll, MIN_TRADES, score, type Book, type Model } from "./learn.ts";
import { methodOf, signalAt, type MethodId } from "./methods.ts";
import { allow, newAccount, roll, trips, type Sized } from "./risk.ts";
import { closeNow, openR, openTrade, step } from "./trade.ts";

export interface Report {
  from: number; to: number; start: number; end: number; learnings: number;
  /** Heure et valeur du compte, une fois par jour. */
  curve: [number, number][];
  maxDrawdownPct: number; sharpe: number | null; sortino: number | null; profitFactor: number | null;
  /** Gain moyen par trade comparé à la chance : sous 2, le hasard peut suffire à l'expliquer. */
  t: number;
  trades: number; won: number; longs: number; shorts: number; avgWin: number; avgLoss: number; worstDay: number;
  worst: { market: string; method: string; at: number; pnl: number; r: number; why: string }[];
  /** Nombre de trades par tranche de résultat, en R. */
  spread: { from: number; to: number; n: number }[];
  dayStops: number; weekStops: number; stoppedAt: number | null; lastTradeAt: number | null;
  /** Nombre de refus par raison. */
  refusals: Record<string, number>;
}
const DAY = 24 * HOUR, BLOCK = 28 * DAY, FIRST = 365 * DAY, MAX_GAP = 2 * HOUR;

/** Les mesures ne lisent que le passé : couper la fin ne les change pas. */
export const cut = (s: Series, n: number): Series => ({
  c: s.c.slice(0, n), atr: s.atr.subarray(0, n), ema20: s.ema20.subarray(0, n), ema50: s.ema50.subarray(0, n), ema200: s.ema200.subarray(0, n),
  adx: s.adx.subarray(0, n), rsi: s.rsi.subarray(0, n), mean: s.mean.subarray(0, n), sd: s.sd.subarray(0, n), regime: s.regime.slice(0, n),
});
/** Nombre de bougies terminées à l'heure `t`. */
export function until(s: Series, t: number) {
  let lo = 0, hi = s.c.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (s.c[mid]!.t + HOUR <= t) lo = mid + 1; else hi = mid; }
  return lo;
}

export function measure(curve: [number, number][], hourlyDrawdownPct: number, done: Sized[]): Pick<Report, "maxDrawdownPct" | "sharpe" | "sortino" | "profitFactor" | "t" | "trades" | "won" | "longs" | "shorts" | "avgWin" | "avgLoss" | "worstDay" | "worst" | "spread"> {
  const rets = curve.slice(1).map(([, v], i) => v / curve[i]![1] - 1), n = rets.length, avg = n ? rets.reduce((a, b) => a + b, 0) / n : 0;
  const sd = n > 1 ? Math.sqrt(rets.reduce((a, b) => a + (b - avg) ** 2, 0) / (n - 1)) : 0, down = n ? Math.sqrt(rets.reduce((a, b) => a + Math.min(0, b) ** 2, 0) / n) : 0;
  const pnl = done.map((t) => t.r * t.riskEur), win = pnl.filter((x) => x > 0), loss = pnl.filter((x) => x <= 0), sum = (l: number[]) => l.reduce((a, b) => a + b, 0);
  const edges = [-Infinity, -1.05, -0.5, 0, 0.5, 1, 2, Infinity];
  return {
    maxDrawdownPct: hourlyDrawdownPct, sharpe: sd > 1e-12 ? (avg / sd) * Math.sqrt(365) : null, sortino: down > 1e-12 ? (avg / down) * Math.sqrt(365) : null,
    profitFactor: sum(loss) < 0 ? sum(win) / -sum(loss) : null, t: done.length >= MIN_TRADES ? score(pnl).t : 0, trades: done.length, won: win.length, longs: done.filter((t) => t.dir > 0).length, shorts: done.filter((t) => t.dir < 0).length,
    avgWin: win.length ? sum(win) / win.length : 0, avgLoss: loss.length ? sum(loss) / loss.length : 0, worstDay: rets.reduce((a, b) => Math.min(a, b), 0) * 100,
    worst: done.map((t, i) => ({ market: marketOf(t.market).name, method: methodOf(t.method).name, at: t.closedAt!, pnl: pnl[i]!, r: t.r, why: t.why! })).sort((a, b) => a.pnl - b.pnl).slice(0, 5).filter((x) => x.pnl < 0),
    spread: edges.slice(1).map((to, i) => ({ from: Math.max(-99, edges[i]!), to: Math.min(99, to), n: done.filter((t) => t.r > edges[i]! && t.r <= to).length })),
  };
}

export async function runPortfolio(book: Book, start: number, progress: (part: number) => void = () => {}, learn = learnAll, delayDays = 0): Promise<Report> {
  const list = MARKETS.filter((m) => book.has(m.id)).map((m) => ({ m, s: book.get(m.id)!, i: 0 }));
  if (!list.length) throw new Error("Aucun prix pour le backtest.");
  const begin = Math.min(...list.map((x) => x.s.c[0]!.t)) + FIRST + delayDays * DAY, end = Math.max(...list.map((x) => x.s.c.at(-1)!.t)) + HOUR;
  if (end - begin < BLOCK) throw new Error("Il faut au moins 13 mois de prix pour le backtest.");
  const a = newAccount(start, begin), done: Sized[] = [], curve: [number, number][] = [[begin, start]], price = new Map<string, number>();
  let open: Sized[] = [], models: Model[] = [], learnings = 0, relearnAt = begin, top = start, drawdown = 0, dayStops = 0, weekStops = 0, stoppedAt: number | null = null;
  const refusals: Record<string, number> = {};
  const equityAt = (t: number) => a.balance + open.reduce((v, x) => v + x.riskEur * openR(x, marketOf(x.market), price.get(x.market) ?? x.entry, t), 0);
  const settle = () => { for (const t of open) if (t.closedAt !== undefined) { a.balance += t.r * t.riskEur; done.push(t); } open = open.filter((t) => t.closedAt === undefined); };
  /** Comme en démo : une méthode qui perd trop pendant le backtest est réduite puis mise en pause. */
  const results = (m: MethodId, g: Group) => done.filter((t) => t.method === m && marketOf(t.market).group === g).map((t) => t.r);
  for (const x of list) { x.i = until(x.s, begin); const last = x.s.c[x.i - 1]; if (last) price.set(x.m.id, last.c); }

  for (let now = begin; now < end; now += HOUR) { // `now` = début de la bougie qu'on va vivre
    if (now >= relearnAt && stoppedAt === null) {
      // Des bougies d'avant `now` seulement.
      const past: Book = new Map(list.map((x) => [x.m.id, cut(x.s, until(x.s, now))] as const).filter(([, s]) => s.c.length > 1000));
      models = await learn(past, models, results); learnings++; relearnAt = now + BLOCK;
      progress((now - begin) / (end - begin));
    }
    const found: { t: Sized; model: Model; m: typeof MARKETS[number] }[] = [];
    for (const x of list) {
      const b = x.s.c[x.i];
      if (!b || b.t !== now) continue;
      for (const t of open) if (t.market === x.m.id) step(t, x.m, b, HOUR);
      price.set(x.m.id, b.c);
      const next = x.s.c[x.i + 1];
      if (next && next.t - b.t <= MAX_GAP) for (const model of models) {
        if (model.group !== x.m.group || !model.weight) continue;
        const sig = signalAt(x.s, x.i, methodOf(model.method), model.params);
        if (sig) found.push({ t: { ...openTrade(sig, x.m, next.o, next.t), riskEur: 0 }, model, m: x.m });
      }
      x.i++;
    }
    settle();
    const at = now + HOUR;
    let equity = equityAt(at);
    roll(a, equity, at);
    for (const t of trips(a, equity)) {
      if (t === "jour") dayStops++; else if (t === "semaine") weekStops++; else {
        stoppedAt = at;
        for (const o of open) closeNow(o, marketOf(o.market), price.get(o.market)!, at);
        settle(); equity = a.balance;
      }
    }
    top = Math.max(top, equity); drawdown = Math.max(drawdown, (1 - equity / top) * 100);
    if (at % DAY === 0 || at >= end) curve.push([at, equity]);
    for (const { t, model, m } of found.sort((p, q) => q.model.weight * q.model.test.avg - p.model.weight * p.model.test.avg)) {
      const v = found.some((f) => f.m === m && f.t.dir !== t.dir) ? { why: "deux méthodes se contredisent" } : allow(a, equity, open, t, m, model.weight);
      if ("why" in v) refusals[v.why] = (refusals[v.why] ?? 0) + 1; else { t.riskEur = v.risk; open.push(t); }
    }
  }
  progress(1);
  return { from: begin, to: end, start, end: curve.at(-1)![1], learnings, curve, ...measure(curve, drawdown, done), dayStops, weekStops, stoppedAt, lastTradeAt: done.at(-1)?.closedAt ?? null, refusals };
}

/** Départs essayés, en jours après le premier possible. Un bot solide doit gagner quel que soit le jour où on le lance. */
export const STARTS = [0, 7, 14, 21, 28, 56];
export interface Start { from: number; pct: number; trades: number; stoppedAt: number | null; curve: [number, number][] }
export type Verdict = "perdant" | "pas prouvé" | "solide";
export interface FullReport extends Report { starts: Start[]; verdict: Verdict }

/** « Solide » demande que tous les départs gagnent, sans arrêt complet, avec assez de trades pour écarter la chance. */
export function judge(runs: Pick<Report, "start" | "end" | "trades" | "t" | "stoppedAt">[]): Verdict {
  const gains = runs.map((r) => r.end / r.start - 1).sort((a, b) => a - b), k = (gains.length - 1) / 2;
  if (gains[Math.floor(k)]! + gains[Math.ceil(k)]! <= 0) return "perdant";
  return runs.length >= 4 && gains[0]! > 0 && runs.every((r) => r.trades >= 100 && r.t >= 2 && r.stoppedAt === null) ? "solide" : "pas prouvé";
}

/** Le même backtest à plusieurs dates de départ. Les chiffres détaillés sont ceux du premier. */
export async function runStarts(book: Book, start: number, progress: (part: number) => void = () => {}, learn = learnAll): Promise<FullReport> {
  const times = [...book.values()].map((s) => s.c), span = Math.max(...times.map((c) => c.at(-1)!.t)) - Math.min(...times.map((c) => c[0]!.t)) - FIRST;
  const delays = STARTS.filter((d) => !d || span - d * DAY >= BLOCK), runs: Report[] = [];
  for (const [i, d] of delays.entries()) runs.push(await runPortfolio(book, start, (p) => progress((i + p) / delays.length), learn, d));
  return { ...runs[0]!, starts: runs.map((r) => ({ from: r.from, pct: (r.end / r.start - 1) * 100, trades: r.trades, stoppedAt: r.stoppedAt, curve: r.curve })), verdict: judge(runs) };
}
