/** Test sur le passé. `replay` rejoue les règles marché par marché, comme dans la vidéo. `runPortfolio` les rejoue avec un seul compte et les mêmes limites qu'en démo.
 * Toujours la même prudence : décision à la fin d'une bougie, ordre à l'ouverture suivante, frais compris, et le stop d'abord en cas de doute. */
import type { Series } from "./analysis.ts";
import { DAY, HOUR, MARKETS, marketOf, type Candle, type Market } from "./data.ts";
import { FIVE, look, nameOf, order, RULES, wave, type BotId, type Rules, type Wave } from "./elan.ts";
import { allow, careful, ELAN_LIMITS, newAccount, roll, trips, type Limits, type Sized } from "./risk.ts";
import { closeNow, openR, openTrade, step, type Trade } from "./trade.ts";

export type Book = Map<string, Series>;
const WEEK = 7 * DAY, sum = (l: number[]) => l.reduce((a, b) => a + b, 0), yearOf = (t: number) => new Date(t).getUTCFullYear();

/** Pour chaque heure, la bougie du bot qui vient de finir quand cette heure s'ouvre, ou −1. */
function endings(r: Rules, w: Wave, h: Candle[]): Int32Array {
  const out = new Int32Array(h.length).fill(-1); let i = 0;
  h.forEach((b, n) => { if (i < w.c.length && w.c[i]!.t + r.size <= b.t) out[n] = i++; });
  return out;
}
/** Vrai si la bougie `i` ouvre un trade. */
const opens = (r: Rules, w: Wave, i: number) => look(r, w, i)?.missing.length === 0;

/** Tous les trades d'un bot sur un marché, un seul à la fois. `k` multiplie les frais. Le dernier peut être encore ouvert. */
export function replay(r: Rules, m: Market, s: Series, k = 1): Trade[] {
  const cost = { ...m, spreadPct: m.spreadPct * k, yearlyPct: m.yearlyPct * k }, w = wave(r, s, m.group, Infinity), ends = endings(r, w, s.c), out: Trade[] = [];
  let t: Trade | undefined;
  s.c.forEach((b, n) => {
    const i = ends[n]!;
    if (i >= 0) {
      if (t && w.sign[i] === -t.dir) { closeNow(t, cost, b.o, b.t, "bougie inverse"); t = undefined; }
      if (!t && opens(r, w, i)) out.push(t = openTrade(order(r, w, i, m.digits), cost, b.o, b.t));
    }
    if (t) { step(t, cost, b, HOUR); if (t.closedAt !== undefined) t = undefined; }
  });
  return out;
}
const ended = (l: Trade[]) => l.filter((t) => t.closedAt !== undefined);

export interface Tally { n: number; won: number; pf: number | null; r: number; avgWin: number; avgLoss: number; streak: number }
/** Bilan d'une suite de trades, en R. `pf` = gains divisés par pertes, `streak` = plus longue série de pertes. */
export function tally(rs: number[]): Tally {
  const win = rs.filter((x) => x > 0), loss = rs.filter((x) => x <= 0); let run = 0, streak = 0;
  for (const x of rs) { run = x > 0 ? 0 : run + 1; streak = Math.max(streak, run); }
  return { n: rs.length, won: win.length, pf: sum(loss) < 0 ? sum(win) / -sum(loss) : null, r: sum(rs), avgWin: win.length ? sum(win) / win.length : 0, avgLoss: loss.length ? sum(loss) / loss.length : 0, streak };
}
/** Dans l'ordre où les trades se ferment. */
const summary = (l: Trade[]) => tally([...l].sort((a, b) => a.closedAt! - b.closedAt!).map((t) => t.r));

/** L'examen : chaque semaine, le bot rejoue ses règles sur les 2 dernières années. */
export const EXAM_EVERY = WEEK;
const LOOK_BACK = 730 * DAY, ENOUGH = 30;
export interface Exam { at: number; rows: { bot: BotId; market: string; normal: Tally; twice: Tally }[]; bots: { bot: BotId; normal: Tally; twice: Tally; ok: boolean }[] }
const recent = (l: Trade[], now: number) => l.filter((t) => t.closedAt !== undefined && t.closedAt <= now && t.closedAt > now - LOOK_BACK);
/** Un bot est arrêté s'il perd, frais compris, sur au moins 30 trades. */
const passes = (t: Tally) => !(t.n >= ENOUGH && t.r < 0);
export function exam(book: Book, now: number): Exam {
  const rows: Exam["rows"] = [], bots: Exam["bots"] = [];
  for (const r of RULES) {
    const all: [Trade[], Trade[]] = [[], []];
    for (const m of MARKETS) {
      const s = r.markets.includes(m.id) ? book.get(m.id) : undefined;
      if (!s) continue;
      const [normal, twice] = [1, 2].map((k) => recent(replay(r, m, s, k), now)) as [Trade[], Trade[]];
      all[0].push(...normal); all[1].push(...twice);
      rows.push({ bot: r.id, market: m.id, normal: summary(normal), twice: summary(twice) });
    }
    const normal = summary(all[0]); bots.push({ bot: r.id, normal, twice: summary(all[1]), ok: passes(normal) });
  }
  return { at: now, rows, bots };
}

/** La vidéo a réglé ses bots sur 2021–2024, puis les a jugés sur la suite. */
export const SPLIT = Date.UTC(2025, 0, 1);
export interface Figures { bot: BotId; design: Tally; fresh: Tally; twice: Tally; others: Tally; years: { year: number; n: number; r: number }[] }
/** Les 4 chiffres de la vidéo : 5 marchés avant 2025, les mêmes depuis 2025, puis avec des frais doublés, et enfin les autres marchés depuis 2025. */
export function figures(book: Book): Figures[] {
  return RULES.map((r) => {
    const run = (ids: string[], k = 1) => ids.flatMap((id) => { const s = book.get(id); return s ? ended(replay(r, marketOf(id), s, k)) : []; });
    const five = run(FIVE), others = run(MARKETS.map((m) => m.id).filter((id) => !FIVE.includes(id))), fresh = (l: Trade[]) => l.filter((t) => t.openedAt >= SPLIT);
    const mine = [...five, ...others].filter((t) => r.markets.includes(t.market)), years = [...new Set(mine.map((t) => yearOf(t.openedAt)))].sort();
    return {
      bot: r.id, design: summary(five.filter((t) => t.openedAt < SPLIT)), fresh: summary(fresh(five)), twice: summary(fresh(run(FIVE, 2))), others: summary(fresh(others)),
      years: years.map((year) => { const l = mine.filter((t) => yearOf(t.openedAt) === year); return { year, n: l.length, r: sum(l.map((t) => t.r)) }; }),
    };
  });
}

interface Measures {
  maxDrawdownPct: number; sharpe: number | null; sortino: number | null; profitFactor: number | null;
  /** Gain moyen par semaine comparé à la chance : sous 2, le hasard peut suffire à l'expliquer. Par semaine, car des trades ouverts ensemble gagnent ou perdent ensemble. */
  t: number;
  /** Part du gain faite par les 2 meilleurs mois, en %. null si le compte n'a pas gagné. */
  bestMonthsPct: number | null;
  trades: number; won: number; longs: number; shorts: number; avgWin: number; avgLoss: number; streak: number; worstDay: number;
  worst: { market: string; method: string; at: number; pnl: number; r: number; why: string }[];
  /** Nombre de trades par tranche de résultat, en R. */
  spread: { from: number; to: number; n: number }[];
}
export interface Run extends Measures {
  from: number; to: number; start: number; end: number; balance: number;
  /** Heure et valeur du compte, une fois par jour. */
  curve: [number, number][];
  /** Trades fermés, dans l'ordre. */
  done: Sized[];
  /** Plus grande part du compte en jeu au moment d'un achat, et plus grand nombre de trades ouverts ensemble. */
  maxOpenRiskPct: number; maxOpen: number;
  dayStops: number; weekStops: number; stoppedAt: number | null; lastTradeAt: number | null;
  /** Nombre de refus par raison. */
  refusals: Record<string, number>;
}

/** Bornes des tranches de résultat, en R : la plupart des trades perdent 1 R, quelques-uns gagnent beaucoup. */
const EDGES = [-Infinity, -0.5, 0, 1, 3, 10, Infinity];
export function measure(curve: [number, number][], hourlyDrawdownPct: number, done: Sized[]): Measures {
  const stats = (l: number[]) => { const n = l.length, avg = n ? sum(l) / n : 0; return { n, avg, sd: n > 1 ? Math.sqrt(sum(l.map((x) => (x - avg) ** 2)) / (n - 1)) : 0 }; };
  const gains = (c: [number, number][]) => c.slice(1).map(([, v], i) => v / c[i]![1] - 1), rets = gains(curve), day = stats(rets), down = rets.length ? Math.sqrt(sum(rets.map((x) => Math.min(0, x) ** 2)) / rets.length) : 0;
  const pnl = done.map((t) => t.r * t.riskEur), win = pnl.filter((x) => x > 0), loss = pnl.filter((x) => x <= 0), week = stats(gains(curve.filter((_, i) => i % 7 === 0))), months = new Map<string, number>();
  curve.slice(1).forEach(([at, v], i) => { const k = new Date(at - 1).toISOString().slice(0, 7); months.set(k, (months.get(k) ?? 0) + v - curve[i]![1]); });
  const gain = curve.at(-1)![1] - curve[0]![1], best = [...months.values()].sort((a, b) => b - a).slice(0, 2);
  return {
    maxDrawdownPct: hourlyDrawdownPct, sharpe: day.sd > 1e-12 ? (day.avg / day.sd) * Math.sqrt(365) : null, sortino: down > 1e-12 ? (day.avg / down) * Math.sqrt(365) : null,
    profitFactor: sum(loss) < 0 ? sum(win) / -sum(loss) : null, t: week.n >= 8 && week.sd > 1e-12 ? (week.avg / week.sd) * Math.sqrt(week.n) : 0, bestMonthsPct: gain > 0 ? (sum(best) / gain) * 100 : null,
    trades: done.length, won: win.length, longs: done.filter((t) => t.dir > 0).length, shorts: done.filter((t) => t.dir < 0).length, streak: tally(pnl).streak,
    avgWin: win.length ? sum(win) / win.length : 0, avgLoss: loss.length ? sum(loss) / loss.length : 0, worstDay: Math.min(0, ...rets) * 100,
    worst: done.map((t, i) => ({ market: marketOf(t.market).name, method: nameOf(t.method), at: t.closedAt!, pnl: pnl[i]!, r: t.r, why: t.why! })).sort((a, b) => a.pnl - b.pnl).slice(0, 5).filter((x) => x.pnl < 0),
    spread: EDGES.slice(1).map((to, i) => ({ from: Math.max(-99, EDGES[i]!), to: Math.min(99, to), n: done.filter((t) => t.r > EDGES[i]! && t.r <= to).length })),
  };
}

/** Un seul compte, les deux bots, tous leurs marchés, et l'examen de chaque semaine fait avec le passé seulement. */
export function runPortfolio(book: Book, o: { start: number; from: number; to?: number; limits?: Limits }): Run {
  const limits = o.limits ?? ELAN_LIMITS, places = MARKETS.filter((m) => book.has(m.id)).map((m) => ({ m, h: book.get(m.id)!.c, n: 0 }));
  // Le bot 4 h passe en premier : si la place manque, c'est lui qui la prend.
  const lanes = RULES.flatMap((r) => places.filter((p) => r.markets.includes(p.m.id)).map((p) => { const s = book.get(p.m.id)!, w = wave(r, s, p.m.group, Infinity); return { r, p, w, ends: endings(r, w, p.h), past: replay(r, p.m, s) }; }));
  if (!lanes.length) throw new Error("Aucun prix pour le test.");
  const from = Math.ceil(o.from / HOUR) * HOUR, end = o.to ?? Math.max(...places.map((p) => p.h.at(-1)!.t)) + HOUR, a = newAccount(o.start, from), price = new Map<string, number>(), done: Sized[] = [], curve: [number, number][] = [[from, o.start]], refusals: Record<string, number> = {};
  let open: Sized[] = [], out = new Set<BotId>(), examAt = from, top = o.start, drawdown = 0, maxOpenRiskPct = 0, maxOpen = 0, dayStops = 0, weekStops = 0, stoppedAt: number | null = null;
  const results = (at: number) => open.map((t) => t.riskEur * openR(t, marketOf(t.market), price.get(t.market) ?? t.entry, at)), value = (at: number) => careful(a.balance, results(at)), equity = (at: number) => a.balance + sum(results(at));
  const settle = () => { for (const t of open) if (t.closedAt !== undefined) { a.balance += t.r * t.riskEur; done.push(t); } open = open.filter((t) => t.closedAt === undefined); };
  for (const p of places) { while (p.h[p.n] && p.h[p.n]!.t < from) p.n++; const last = p.h[p.n - 1]; if (last) price.set(p.m.id, last.c); }

  for (let now = from; now < end; now += HOUR) { // `now` = début de l'heure qu'on va vivre
    if (now >= examAt) { out = new Set(RULES.filter((r) => !passes(summary(recent(lanes.filter((x) => x.r === r).flatMap((x) => x.past), now)))).map((r) => r.id)); examAt = now + EXAM_EVERY; }
    // 1. À l'ouverture : une bougie qui vient de finir ferme un trade, puis en ouvre un autre.
    const plans: (typeof lanes)[number][] = [];
    for (const x of lanes) {
      const b = x.p.h[x.p.n], i = x.ends[x.p.n]!;
      if (b?.t !== now || i < 0) continue;
      const t = open.find((y) => y.market === x.p.m.id && y.method === x.r.id);
      if (t && x.w.sign[i] === -t.dir) closeNow(t, x.p.m, b.o, now, "bougie inverse");
      if ((!t || t.closedAt !== undefined) && opens(x.r, x.w, i)) plans.push(x);
    }
    settle(); roll(a, value(now), now);
    for (const x of plans) {
      const { m } = x.p, b = x.p.h[x.p.n]!, t: Sized = { ...openTrade(order(x.r, x.w, x.ends[x.p.n]!, m.digits), m, b.o, now), riskEur: 0 }, worth = value(now), v = out.has(x.r.id) ? { why: FAILED } : allow(a, worth, open, t, m, limits);
      if ("why" in v) { refusals[v.why] = (refusals[v.why] ?? 0) + 1; continue; }
      t.riskEur = v.risk; open.push(t); maxOpen = Math.max(maxOpen, open.length); maxOpenRiskPct = Math.max(maxOpenRiskPct, (sum(open.map((y) => y.riskEur)) / worth) * 100);
    }
    // 2. L'heure passe : les stops jouent.
    for (const p of places) {
      const b = p.h[p.n];
      if (b?.t !== now) continue;
      for (const t of open) if (t.market === p.m.id) step(t, p.m, b, HOUR);
      price.set(p.m.id, b.c); p.n++;
    }
    settle();
    // 3. À la fin de l'heure : les limites de perte.
    const at = now + HOUR;
    for (const t of trips(a, value(at), limits)) {
      if (t === "jour") dayStops++; else if (t === "semaine") weekStops++; else { stoppedAt = at; for (const y of open) closeNow(y, marketOf(y.market), price.get(y.market)!, at); settle(); }
    }
    const worth = equity(at); top = Math.max(top, worth); drawdown = Math.max(drawdown, (1 - worth / top) * 100);
    if (a.stopped) { // le vrai bot attendrait une décision : le compte ne bouge plus
      for (const t of [Math.ceil(at / DAY) * DAY, end]) if (t > curve.at(-1)![0] && t <= end) curve.push([t, worth]);
      break;
    }
    if (at % DAY === 0 || at >= end) curve.push([at, worth]);
  }
  return {
    from, to: end, start: o.start, end: curve.at(-1)![1], balance: a.balance, curve, done, ...measure(stoppedAt === null ? curve : curve.filter(([at]) => at <= stoppedAt! + DAY), drawdown, done),
    maxOpenRiskPct, maxOpen, dayStops, weekStops, stoppedAt, lastTradeAt: done.at(-1)?.closedAt ?? null, refusals,
  };
}
export const FAILED = "ce bot a raté son examen : il perd sur les 2 dernières années";

export interface Start { from: number; pct: number; trades: number; drawdownPct: number; stoppedAt: number | null; curve: [number, number][] }
export type Verdict = "perdant" | "pas prouvé" | "solide";
export interface FullReport extends Omit<Run, "done"> { bots: ({ bot: BotId; eur: number } & Tally)[]; starts: Start[]; figures: Figures[]; verdict: Verdict }

/** « Solide » : le premier essai de la liste doit écarter la chance, et aucun départ ne doit perdre ni finir en arrêt complet. */
export function judge(runs: Pick<Run, "start" | "end" | "trades" | "t" | "stoppedAt">[]): Verdict {
  const gains = runs.map((r) => r.end / r.start - 1).sort((a, b) => a - b), k = (gains.length - 1) / 2, main = runs[0]!;
  if (gains[Math.floor(k)]! + gains[Math.ceil(k)]! <= 0) return "perdant";
  return runs.length >= 4 && main.trades >= 100 && main.t >= 2 && gains[0]! > 0 && runs.every((r) => r.stoppedAt === null) ? "solide" : "pas prouvé";
}

/** Recul nécessaire avant le premier trade, et durée minimum d'un essai. */
const WARM = 60 * DAY, SHORTEST = 91 * DAY;
/** Le même test avec un départ par année civile. Le détail est celui de 2025, le début des années que la vidéo n'a pas utilisées pour régler ses bots. */
export async function runStarts(book: Book, start: number, progress: (part: number) => void = () => {}): Promise<FullReport> {
  const all = [...book.values()].map((s) => s.c).filter((c) => c.length);
  if (!all.length) throw new Error("Aucun prix pour le test.");
  const first = Math.min(...all.map((c) => c[0]!.t)) + WARM, end = Math.max(...all.map((c) => c.at(-1)!.t)) + HOUR, froms: number[] = [];
  if (end - first < SHORTEST) throw new Error("Il faut au moins 5 mois de prix pour le test.");
  for (let y = yearOf(first - 1) + 1; Date.UTC(y, 0, 1) <= end - SHORTEST; y++) froms.push(Date.UTC(y, 0, 1));
  if (!froms.length) froms.push(first);
  const runs: Run[] = [];
  for (const from of froms) {
    runs.push(runPortfolio(book, { start, from })); progress(runs.length / (froms.length + 1));
    await new Promise((r) => setImmediate(r)); // la page reste vivante
  }
  const main = runs.find((r) => r.from === SPLIT) ?? runs[0]!, { done, ...detail } = main, list = figures(book);
  progress(1);
  return {
    ...detail, figures: list, verdict: judge([main, ...runs.filter((r) => r !== main)]),
    bots: RULES.map((r) => { const l = done.filter((t) => t.method === r.id); return { bot: r.id, eur: sum(l.map((t) => t.r * t.riskEur)), ...summary(l) }; }),
    // Une valeur par semaine suffit pour dessiner les courbes.
    starts: runs.map((r) => ({ from: r.from, pct: (r.end / r.start - 1) * 100, trades: r.trades, drawdownPct: r.maxDrawdownPct, stoppedAt: r.stoppedAt, curve: r.curve.filter((_, i) => i % 7 === 0 || i === r.curve.length - 1) })),
  };
}
