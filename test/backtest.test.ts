import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { prepare } from "../src/trading/analysis.ts";
import { exam, figures, judge, measure, replay, runPortfolio, runStarts, tally, type Book } from "../src/trading/backtest.ts";
import { DAY, HOUR, marketOf, type Candle } from "../src/trading/data.ts";
import { RULES, type Rules } from "../src/trading/elan.ts";
import { ELAN_LIMITS, type Sized } from "../src/trading/risk.ts";
import { openTrade } from "../src/trading/trade.ts";

const [four, one] = RULES as [Rules, Rules], btc = marketOf("btc"), or = marketOf("or"), T0 = Date.UTC(2024, 11, 2), near = (a: number, b: number, e = 1e-6) => assert.ok(Math.abs(a - b) < e, `${a} ≠ ${b}`);
/** Vrais prix du Bitcoin autour de l'exemple de la vidéo. */
const real = () => { const f = JSON.parse(readFileSync(join(import.meta.dirname, "prix-btc-2023.json"), "utf8")) as { from: number; hours: [number, number, number, number][] }; return f.hours.map(([o, h, l, c], i): Candle => ({ t: f.from + i * HOUR, o, h, l, c, v: 1 })); };
/** Prix aléatoires mais toujours identiques, avec des accélérations et des pauses de marché. */
function walk(n: number, seed = 1, start = 100, from = T0) {
  let x = seed, p = start, push = 0; const rnd = () => (x = (x * 16807) % 2147483647) / 2147483647;
  return Array.from({ length: n }, (_, i): Candle => {
    if (i % 60 === 0) push = (rnd() - 0.42) * 0.02;
    const o = p; p *= 1 + (rnd() - 0.5) * 0.006 + (i % 60 < 5 ? push : 0);
    return { t: from + i * HOUR, o, h: Math.max(o, p) * (1 + rnd() * 0.001), l: Math.min(o, p) * (1 - rnd() * 0.001), c: p, v: i % 60 < 5 ? 300 : 80 + rnd() * 40 };
  });
}

test("l'exemple de la vidéo, trade complet : plus de 40 fois le stop, et environ 34 fois le risque une fois tous les frais payés", () => {
  const l = replay(four, btc, prepare(real())), t = l.find((x) => new Date(x.openedAt).toISOString().startsWith("2023-01-09T00"))!;
  near(t.entry, 17_128, 20); assert.equal(t.why, "bougie inverse"); assert.equal(new Date(t.closedAt!).toISOString().slice(0, 13), "2023-02-09T04"); near(t.legs[0]!.exit!, 22_520, 20);
  const exit = t.legs[0]!.exit!, dist = t.entry - t.stop, trip = t.entry * 0.0015, nights = ((t.closedAt! - t.openedAt) / DAY) * (0.2 / 365) * t.entry;
  assert.ok((exit - t.entry) / dist > 40); near(t.r, (exit - t.entry - trip - nights) / (dist + trip), 1e-9); near(t.r, 33.8, 0.1);
  const twice = replay(four, btc, prepare(real()), 2).find((x) => x.openedAt === t.openedAt)!; assert.ok(twice.r < t.r - 1, "frais doublés");
});

test("rejouer : décision à la fin de la bougie, ordre à l'ouverture suivante, et la suite ne change rien au passé", () => {
  for (const r of RULES) {
    const c = walk(9000, 11), all = replay(r, or, prepare(c)), done = all.filter((t) => t.closedAt !== undefined);
    assert.ok(done.length > 15, `${r.id} : ${done.length} trades`); assert.ok(done.some((t) => t.why === "bougie inverse") && done.some((t) => t.why === "stop"));
    for (const t of all) {
      const i = c.findIndex((b) => b.t === t.openedAt); assert.equal(t.entry, c[i]!.o); assert.equal(t.openedAt % r.size, 0, "entrée juste après la fin d'une bougie du bot");
      if (t.why === "bougie inverse") { const k = c.findIndex((b) => b.t === t.closedAt); assert.equal(t.legs[0]!.exit, c[k]!.o); assert.equal(t.closedAt! % r.size, 0); }
      if (r === four) assert.equal(t.dir, 1);
    }
    done.slice(1).forEach((t, i) => assert.ok(t.openedAt >= done[i]!.closedAt!, "un seul trade à la fois par marché"));
    for (const n of [4001, 6503]) { const cut = replay(r, or, prepare(c.slice(0, n))).filter((t) => t.closedAt !== undefined); assert.deepEqual(cut, done.filter((t) => t.closedAt! <= T0 + n * HOUR).slice(0, cut.length)); assert.ok(cut.length >= done.filter((t) => t.closedAt! < T0 + n * HOUR).length); }
  }
});

test("signal juste avant une fermeture : l'ordre part à la réouverture, au prix de la réouverture", () => {
  const c = real(), i = c.findIndex((b) => b.t === Date.UTC(2023, 0, 9)), shut = c.map((b, k) => (k < i ? b : { ...b, t: b.t + 48 * HOUR })), t = replay(four, btc, prepare(shut)).find((x) => x.openedAt === Date.UTC(2023, 0, 11))!;
  assert.equal(t.entry, c[i]!.o);
});

test("comptage : profit factor, gain et perte moyens, et plus longue série de pertes", () => {
  assert.deepEqual(tally([5, -1, -1, 4, -1]), { n: 5, won: 2, pf: 3, r: 6, avgWin: 4.5, avgLoss: -1, streak: 2 });
  assert.deepEqual(tally([]), { n: 0, won: 0, pf: null, r: 0, avgWin: 0, avgLoss: 0, streak: 0 }); assert.equal(tally([2]).pf, null);
});

const DAYS = 700, book = (): Book => new Map([["or", prepare(walk(DAYS * 24, 11))], ["btc", prepare(walk(DAYS * 24, 23, 30_000))], ["eth", prepare(walk(DAYS * 24, 35, 2000))]]);

test("compte entier : sans limite atteinte, exactement les mêmes trades que marché par marché, et chaque euro compté", () => {
  const b = book(), from = T0 + 60 * DAY, free = { ...ELAN_LIMITS, riskPct: 0.01, openRiskPct: 100, dayLossPct: 100, weekLossPct: 100, stopPct: 100, marginPct: 1e6 }, r = runPortfolio(b, { start: 10_000, from, limits: free });
  const alone = RULES.flatMap((x) => [...b.keys()].filter((id) => x.markets.includes(id)).flatMap((id) => replay(x, marketOf(id), b.get(id)!).filter((t) => t.openedAt >= from && t.closedAt !== undefined && t.closedAt <= r.to)));
  assert.equal(r.trades, alone.length); assert.ok(r.trades > 80, `${r.trades} trades`);
  near(r.done.reduce((a, t) => a + t.r, 0), alone.reduce((a, t) => a + t.r, 0), 1e-6);
  near(r.balance, 10_000 + r.done.reduce((a, t) => a + t.r * t.riskEur, 0), 1e-6);
  assert.deepEqual(runPortfolio(b, { start: 10_000, from, limits: free }), r, "deux fois le même résultat");
  // Couper la fin ne change pas le passé.
  const early = runPortfolio(new Map([...b].map(([id, s]) => [id, prepare(s.c.slice(0, 500 * 24))])), { start: 10_000, from, limits: free }), same = early.curve.slice(0, -1);
  assert.deepEqual(r.curve.slice(0, same.length), same);
});

test("compte entier : jamais plus que la limite en jeu, et l'arrêt complet se déclenche sur l'argent encaissé, pas sur les gains en cours", () => {
  const b = book(), from = T0 + 60 * DAY, tight = { ...ELAN_LIMITS, riskPct: 2, openRiskPct: 3 }, r = runPortfolio(b, { start: 10_000, from, limits: tight });
  assert.ok(r.maxOpenRiskPct <= 3.001, `${r.maxOpenRiskPct}`); assert.ok(Object.keys(r.refusals).length > 0);
  // Un marché qui ne fait que rendre ses gains : la valeur baisse beaucoup, mais rien n'a été perdu.
  const up = real(), peak = up.findIndex((x) => x.t === Date.UTC(2023, 1, 8)), c = up.slice(0, peak), top = c.at(-1)!.c;
  for (let k = 0; k < 300; k++) { const o = c.at(-1)!.c, p = top - (top - 17_600) * Math.min(1, k / 290); c.push({ t: c.at(-1)!.t + HOUR, o, h: Math.max(o, p) + 1, l: Math.min(o, p) - 1, c: p, v: 1 }); }
  const g = runPortfolio(new Map([["btc", prepare(c)]]), { start: 10_000, from: Date.UTC(2023, 0, 8), limits: { ...ELAN_LIMITS, riskPct: 0.5 } });
  assert.ok(g.maxDrawdownPct > 11, `${g.maxDrawdownPct}`); assert.equal(g.stoppedAt, null);
});

test("compte entier : après l'arrêt complet, plus rien ne se passe", () => {
  // Fausses bougies d'élan à répétition : tout est perdu, trade après trade.
  const c: Candle[] = []; let p = 100;
  for (let i = 0; i < 6000; i++) { const z = i % 48, o = p; if (i > 1500 && z === 4) p += 3; else if (z > 4 && z < 12 && i > 1500) p -= 0.45; else p += 0.004; c.push({ t: T0 + i * HOUR, o, h: Math.max(o, p) + 0.1, l: Math.min(o, p) - 0.1, c: p, v: z === 4 ? 500 : 100 }); }
  const r = runPortfolio(new Map([["btc", prepare(c)], ["eth", prepare(c)]]), { start: 10_000, from: T0 + 40 * DAY, limits: { ...ELAN_LIMITS, riskPct: 1 } });
  assert.ok(r.stoppedAt! > r.from && r.stoppedAt! < r.to, "la série choisie doit finir en arrêt complet"); assert.ok(r.lastTradeAt! <= r.stoppedAt!);
  assert.ok(r.end > 8900 && r.end < 9100, `${r.end}`); assert.deepEqual(r.curve.at(-1), [r.to, r.end]);
});

test("examen : 2 dernières années, frais normaux et doublés, et un bot qui perd partout est arrêté", () => {
  const b = book(), end = b.get("or")!.c.at(-1)!.t + HOUR, e = exam(b, end);
  assert.deepEqual(e.rows.map((x) => `${x.bot} ${x.market}`), ["4h or", "4h btc", "4h eth", "1h or", "1h btc", "1h eth"]);
  for (const x of e.rows) { assert.ok(x.twice.r < x.normal.r); assert.equal(x.normal.n, x.twice.n); }
  assert.equal(e.bots[0]!.normal.n, e.rows.filter((x) => x.bot === "4h").reduce((a, x) => a + x.normal.n, 0));
  // Que des fausses cassures : le bot 1 h perd à chaque fois.
  const c: Candle[] = []; let p = 100;
  for (let i = 0; i < 9000; i++) { const z = i % 48, o = p; if (z === 4) p += 3; else if (z > 4 && z < 12) p -= 0.43; else p += 0.004; c.push({ t: T0 + i * HOUR, o, h: Math.max(o, p) + 0.1, l: Math.min(o, p) - 0.1, c: p, v: z === 4 ? 500 : 100 }); }
  const bad = exam(new Map([["btc", prepare(c)]]), T0 + 9000 * HOUR).bots.find((x) => x.bot === "1h")!;
  assert.ok(bad.normal.n >= 30 && bad.normal.r < 0, JSON.stringify(bad.normal)); assert.equal(bad.ok, false);
  // Trop peu de trades pour juger : le bot continue.
  assert.equal(exam(new Map([["btc", prepare(c.slice(0, 2500))]]), T0 + 2500 * HOUR).bots.find((x) => x.bot === "1h")!.ok, true);
  // Des pertes vieilles de plus de 2 ans ne comptent plus.
  assert.equal(exam(new Map([["btc", prepare(c)]]), T0 + 9000 * HOUR + 730 * DAY).bots.find((x) => x.bot === "1h")!.normal.n, 0);
});

test("les 4 chiffres de la vidéo sont calculés sur les bonnes périodes et les bons marchés", () => {
  const b = book(), f = figures(b), g = f.find((x) => x.bot === "4h")!, all = (id: string, k = 1) => replay(four, marketOf(id), b.get(id)!, k).filter((t) => t.closedAt !== undefined), y25 = Date.UTC(2025, 0, 1);
  const n = ["or", "btc", "eth"].flatMap((id) => all(id)).filter((t) => t.openedAt >= y25);
  assert.equal(g.fresh.n, n.length); near(g.fresh.r, n.reduce((a, t) => a + t.r, 0)); assert.equal(g.others.n, 0); assert.equal(g.twice.n, g.fresh.n); assert.ok(g.twice.r < g.fresh.r);
  assert.deepEqual(g.years.map((y) => y.year), [2024, 2025, 2026].filter((y) => ["or", "btc", "eth"].some((id) => all(id).some((t) => new Date(t.openedAt).getUTCFullYear() === y))));
  near(g.years.reduce((a, y) => a + y.r, 0), ["or", "btc", "eth"].flatMap((id) => all(id)).reduce((a, t) => a + t.r, 0));
});

test("mesures du compte, vérifiées à la main", () => {
  const sized = (r: number, dir: 1 | -1 = 1): Sized => ({ ...openTrade({ method: "4h", dir, reason: "", stopDist: 10, legs: [{ offset: 0 }] }, or, 1000, T0), riskEur: 100, r, closedAt: T0, why: "stop" });
  const m = measure([[0, 100], [DAY, 110], [2 * DAY, 99]], 10, [sized(2), sized(-1, -1), sized(-1)]);
  near(m.worstDay, -10); near(m.profitFactor!, 1); assert.deepEqual([m.trades, m.won, m.longs, m.shorts, m.streak], [3, 1, 2, 1, 2]); near(m.sharpe!, 0, 1e-9); assert.equal(m.worst.length, 2);
  const flat = measure([[0, 100], [DAY, 100]], 0, []); assert.deepEqual([flat.sharpe, flat.sortino, flat.profitFactor], [null, null, null]);
});

test("verdict : une seule bonne période ne prouve rien", () => {
  const r = (pct: number, x = {}) => ({ start: 100, end: 100 + pct, trades: 150, t: 2.5, stoppedAt: null, ...x }), all = (l: number[]) => l.map((p) => r(p));
  assert.equal(judge(all([12, 11, 1, -2, -6, -9])), "perdant"); assert.equal(judge(all([12, 11, 5, 4, 3, -9])), "pas prouvé"); assert.equal(judge(all([12, 11, 5, 4, 3, 2])), "solide");
  for (const bad of [{ trades: 40 }, { t: 1.2 }, { stoppedAt: 5 }]) assert.equal(judge([r(12, bad), r(11), r(5), r(4)]), "pas prouvé");
  assert.equal(judge([r(12), r(3), r(4), r(5, { stoppedAt: 5 })]), "pas prouvé"); assert.equal(judge([r(12)]), "pas prouvé");
});

test("départs : un par année civile, et le détail est celui des années que la vidéo n'a pas utilisées", async () => {
  const b: Book = new Map([["btc", prepare(walk(1300 * 24, 23, 30_000, Date.UTC(2023, 4, 1)))], ["or", prepare(walk(1300 * 24, 11, 2000, Date.UTC(2023, 4, 1)))]]), steps: number[] = [], r = await runStarts(b, 10_000, (p) => steps.push(p));
  assert.deepEqual(r.starts.map((s) => new Date(s.from).toISOString().slice(0, 10)), ["2024-01-01", "2025-01-01", "2026-01-01"]); assert.equal(r.from, Date.UTC(2025, 0, 1));
  assert.equal(steps.at(-1), 1); assert.ok(steps.every((x, i) => !i || x >= steps[i - 1]!)); assert.ok(r.bots.length === 2 && r.figures.length === 2);
  await assert.rejects(runStarts(new Map(), 10_000), /Aucun prix/);
});
