/** Apprentissage : règle les méthodes sur le passé, à partir de leurs erreurs, puis les juge sur des prix jamais utilisés pour les régler. */
import { REGIMES, WARMUP, type Regime, type Series } from "./analysis.ts";
import { HOUR, MARKETS, type Group, type Market } from "./data.ts";
import { METHODS, signalAt, type Method, type MethodId, type Params } from "./methods.ts";
import { diagnose, openTrade, step, type Mistake, type Trade } from "./trade.ts";

export interface Result { r: number; at: number; regime: Regime; mistake: Mistake | null }
export interface Score { n: number; avg: number; t: number; won: number }
export type Status = "validée" | "à l'essai" | "en pause";
export interface Model { method: MethodId; group: Group; params: Params; status: Status; weight: number; train: Score; test: Score; topMistake: Mistake | null; lesson: string; changed: boolean; note: string | null }
export type Book = Map<string, Series>;

/** Le bot réapprend chaque semaine, en démo comme dans le backtest. */
export const LEARN_EVERY = 7 * 24 * HOUR;
/** En dessous, pas de jugement. */
export const MIN_TRADES = 30;
const TRAIN_PART = 0.7, MIN_TRAIN = 40;
/** Un signal juste avant une fermeture du marché est ignoré, même courte : à la réouverture, il est trop vieux. */
export const MAX_GAP = HOUR;

export function score(rs: number[]): Score {
  const n = rs.length, avg = n ? rs.reduce((a, b) => a + b, 0) / n : 0;
  const sd = n > 1 ? Math.sqrt(rs.reduce((a, b) => a + (b - avg) ** 2, 0) / (n - 1)) : 0;
  return { n, avg, t: sd ? (avg / sd) * Math.sqrt(n) : 0, won: rs.filter((r) => r > 0).length };
}

/** Rejoue une méthode sur [from, to[, un trade à la fois. Les trades encore ouverts à la fin sont ignorés. */
export function backtest(s: Series, m: Market, method: Method, p: Params, from = 0, to = s.c.length): Result[] {
  const out: Result[] = [];
  let t: Trade | null = null;
  for (let i = Math.max(from, WARMUP); i < to; i++) {
    const b = s.c[i]!;
    if (t) {
      step(t, m, b, HOUR);
      if (t.closedAt !== undefined) {
        out.push({ r: t.r, at: t.closedAt, regime: t.regime, mistake: diagnose(t, s.c.slice(i + 1, Math.min(i + 25, to)), s.regime[i]!) });
        t = null;
      }
    }
    const next = s.c[i + 1];
    if (t || !next || i + 1 >= to || next.t - b.t > MAX_GAP) continue;
    const sig = signalAt(s, i, method, p);
    if (sig) t = openTrade(sig, m, next.o, next.t);
  }
  return out;
}

const BASE: Params[] = [1.5, 2.5].flatMap((stopAtr) => [1.5, 3].flatMap((targetR) => [false, true].map((strict) => ({ stopAtr, targetR, strict, skip: [] as Regime[] }))));
const count = (rs: Result[]) => {
  const by = new Map<Mistake, number>();
  for (const { mistake: k } of rs) if (k) by.set(k, (by.get(k) ?? 0) + 1);
  return [...by].sort((a, b) => b[1] - a[1]);
};
const round = (x: number) => Math.round(x * 100) / 100;

/** Ce que chaque erreur suggère de changer. */
export function variants(p: Params, rs: Result[]): { params: Params; idea: string }[] {
  const out: { params: Params; idea: string }[] = [];
  for (const [k] of count(rs).filter(([k]) => k !== "perte normale").slice(0, 2)) {
    if (k === "stop trop serré") out.push({ params: { ...p, stopAtr: round(p.stopAtr * 1.4) }, idea: "éloigner le stop" });
    if (k === "gain rendu" || k === "temps écoulé") out.push({ params: { ...p, targetR: round(p.targetR * 0.7) }, idea: "rapprocher l'objectif" });
    if (k === "faux signal" && !p.strict) out.push({ params: { ...p, strict: true }, idea: "exiger un signal plus net" });
  }
  const worst = REGIMES.map((r) => ({ r, s: score(rs.filter((x) => x.regime === r).map((x) => x.r)) })).filter((x) => x.s.n >= 20 && x.s.avg < 0).sort((a, b) => a.s.avg * a.s.n - b.s.avg * b.s.n)[0];
  if (worst && !p.skip.includes(worst.r)) out.push({ params: { ...p, skip: [...p.skip, worst.r] }, idea: `ne plus trader quand le marché est « ${worst.r} »` });
  return out;
}

/** Calcule, ou reprend le résultat déjà calculé sous ce nom. */
type Once = <T>(key: string, make: () => T) => T;
/** Calculs déjà faits, à une date donnée. Le backtest refait le même apprentissage pour chaque date de départ. */
export interface Memo { at: number; map: Map<string, unknown> }

/** Règle une méthode pour une famille de marchés. `live` = résultats du compte démo. */
export function learnOne(book: Book, method: Method, group: Group, old?: Model, live: number[] = [], once: Once = (_, make) => make()): Model {
  const markets = MARKETS.filter((m) => m.group === group && book.has(m.id));
  const run = (p: Params, test: boolean) => markets.flatMap((m) => {
    const s = book.get(m.id)!, cut = Math.floor(s.c.length * TRAIN_PART);
    return test ? backtest(s, m, method, p, cut) : backtest(s, m, method, p, 0, cut);
  });
  const rate = (rs: Result[]) => { const s = score(rs.map((r) => r.r)); return { s, v: s.n < MIN_TRAIN ? -99 + s.n / 1000 : s.t }; };
  const judge = (p: Params, test: boolean) => once(`${JSON.stringify(p)} ${test}`, () => score(run(p, test).map((r) => r.r)));
  // Le meilleur réglage du passé, sans regarder l'ancien : la partie longue de l'apprentissage.
  const found = once("meilleur", () => {
    const tried = BASE.map((params) => { const rs = run(params, false); return { params, rs, idea: "", ...rate(rs) }; });
    let best = tried.reduce((a, b) => (b.v > a.v ? b : a));
    const topMistake = count(best.rs)[0]?.[0] ?? null, ideas: string[] = [];
    for (let round = 0; round < 3; round++) {
      const next = variants(best.params, best.rs).map((x) => { const rs = run(x.params, false); return { ...x, rs, ...rate(rs) }; }).sort((a, b) => b.v - a.v)[0];
      if (!next || next.v <= best.v) break;
      ideas.push(next.idea); best = next;
    }
    return { params: best.params, train: best.s, topMistake, ideas };
  });
  const { topMistake, ideas } = found;
  let { params, train } = found, test = judge(params, true), changed = !old;
  let lesson = `Erreur la plus fréquente : ${topMistake ?? "aucune"}. ${ideas.length ? `Correction gardée : ${ideas.join(", puis ")}.` : "Aucune correction n'a fait mieux."}`;
  if (old && JSON.stringify(old.params) !== JSON.stringify(params)) {
    const kept = judge(old.params, true);
    // Un nouveau réglage doit aussi battre l'ancien sur les prix de contrôle.
    if (test.n >= MIN_TRADES && test.avg > kept.avg + 0.02) changed = true;
    else { lesson += " Le nouveau réglage ne fait pas mieux que l'ancien sur les prix de contrôle : l'ancien est gardé."; params = old.params; train = judge(params, false); test = kept; }
  }
  let status: Status = "en pause", weight = 0, note: string | null = null;
  if (test.n >= MIN_TRADES && test.avg > 0 && train.avg > 0) [status, weight] = test.t >= 1 ? ["validée", 1] : ["à l'essai", 0.25];
  const real = score(live.slice(-60));
  if (weight && real.n >= MIN_TRADES && real.avg < 0) {
    if (real.avg < -0.15) { status = "en pause"; weight = 0; note = `Perd en démo (${real.n} trades) : mise en pause.`; }
    else { weight /= 2; note = `Perd un peu en démo (${real.n} trades) : mise divisée par deux.`; }
  }
  return { method: method.id, group, params, status, weight, train, test, topMistake, lesson, changed, note };
}

export const GROUPS: Group[] = ["matières", "crypto", "forex", "indice"];
/** Rend la main entre deux méthodes pour que la page reste vivante. */
export async function learnAll(book: Book, old: Model[] = [], live: (m: MethodId, g: Group) => number[] = () => [], progress: (text: string) => void = () => {}, only: Group[] = GROUPS, memo?: Memo): Promise<Model[]> {
  const out: Model[] = [];
  for (const group of GROUPS) for (const method of METHODS) {
    const had = old.find((o) => o.method === method.id && o.group === group);
    // Prix indisponibles, ou famille non demandée : on garde ce qu'on savait.
    if (!only.includes(group) || !MARKETS.some((m) => m.group === group && book.has(m.id))) { if (had) out.push(had); continue; }
    progress(`${method.name}, ${group}`);
    const once: Once | undefined = memo && ((key, make) => {
      const k = `${memo.at} ${method.id} ${group} ${key}`;
      if (!memo.map.has(k)) memo.map.set(k, make());
      return memo.map.get(k) as ReturnType<typeof make>;
    });
    out.push(learnOne(book, method, group, had, live(method.id, group), once));
    await new Promise((r) => setImmediate(r));
  }
  return out;
}
