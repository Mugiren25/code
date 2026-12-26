import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { prepare, type Regime } from "../src/trading/analysis.ts";
import { LIMITS, START, TradingBot, type BotDeps } from "../src/trading/bot.ts";
import { HOUR, marketOf, MARKETS, merge, parseChart, type Candle, type Chart } from "../src/trading/data.ts";
import { backtest, learnOne, score, variants, type Model } from "../src/trading/learn.ts";
import { METHODS, methodOf, signalAt, type Params } from "../src/trading/methods.ts";
import { closeNow, diagnose, exposure, openTrade, step, type Signal } from "../src/trading/trade.ts";
import { serveTrading } from "../src/trading/web.ts";

const T0 = Date.UTC(2026, 0, 5), or = marketOf("or"), near = (a: number, b: number, e = 1e-6) => assert.ok(Math.abs(a - b) < e, `${a} ≠ ${b}`);
const bar = (i: number, o: number, h: number, l: number, c: number): Candle => ({ t: T0 + i * HOUR, o, h, l, c, v: 1 });
/** Prix aléatoires mais toujours identiques. */
function walk(n: number, seed = 1, start = 100, vol = 0.004) {
  let x = seed, p = start;
  const rnd = () => (x = (x * 16807) % 2147483647) / 2147483647;
  return Array.from({ length: n }, (_, i) => { const o = p; p *= 1 + (rnd() - 0.5) * 2 * vol; return bar(i, o, Math.max(o, p) * (1 + rnd() * vol / 2), Math.min(o, p) * (1 - rnd() * vol / 2), p); });
}
const sig = (x: Partial<Signal> = {}): Signal => ({ method: "tendance", dir: 1, regime: "hausse", reason: "", stopDist: 10, holdHours: 48, legs: [{ offset: 0, target: 2 }], ...x });
const P: Params = { stopAtr: 2, targetR: 2, strict: false, skip: [] };

test("Yahoo : trous retirés, bougie en cours ignorée, doublons fusionnés", () => {
  const s = T0 / 1000, raw = { chart: { result: [{ meta: { regularMarketPrice: 5, regularMarketTime: s + 3 * 3600 + 60 }, timestamp: [s, s + 3600, s + 7200, s + 7300, s + 10800], indicators: { quote: [{ open: [1, null, 2, 3, 4], high: [2, null, 3, 4, 5], low: [1, null, 2, 1, 4], close: [2, null, 3, 3, 5], volume: [1, null, 1, 2, null] }] } }] } };
  const c = parseChart(raw, HOUR);
  assert.deepEqual(c.candles, [{ t: T0, o: 1, h: 2, l: 1, c: 2, v: 1 }, { t: T0 + 2 * HOUR, o: 2, h: 4, l: 1, c: 3, v: 3 }]);
  assert.throws(() => parseChart({ chart: { result: null } }, HOUR), /prix absent/);
  assert.deepEqual(merge([bar(0, 1, 1, 1, 1), bar(1, 1, 1, 1, 1)], [bar(1, 2, 2, 2, 2)]).map((x) => x.o), [1, 2]);
});

test("aucune mesure ni aucun signal ne lit le futur", () => {
  const all = walk(700, 7), full = prepare(all);
  for (const n of [300, 451, 602]) {
    const cut = prepare(all.slice(0, n)), i = n - 1;
    for (const k of ["atr", "ema20", "ema50", "ema200", "adx", "rsi", "mean", "sd"] as const) near(cut[k][i]!, full[k][i]!);
    assert.equal(cut.regime[i], full.regime[i]);
    for (const m of METHODS) assert.deepEqual(signalAt(cut, i, m, P), signalAt(full, i, m, P));
  }
});

test("chaque méthode trouve des signaux, dans les deux sens", () => {
  // Des chocs réguliers, parfois effacés ensuite, pour le retournement.
  let k = 1;
  const s = prepare(walk(17000, 3).map((b, i) => { const z = i % 400, d = i % 800 < 400 ? 1 : -1; if (z >= 300 && z < 303) k *= 1 + d * 0.012; if (z >= 304 && z < 307) k *= 1 - d * 0.009; return { ...b, o: b.o * k, h: b.h * k, l: b.l * k, c: b.c * k }; }));
  for (const m of METHODS) {
    const dirs = new Set(s.c.map((_, i) => signalAt(s, i, m, P)?.dir));
    assert.ok(dirs.has(1) && dirs.has(-1), m.id);
  }
});

test("un stop touché coûte 1 R frais compris, un objectif rapporte un peu moins que prévu", () => {
  for (const dir of [1, -1] as const) {
    const lose = openTrade(sig({ dir }), or, 1000, T0);
    step(lose, or, bar(0, 1000, 1011, 989, 1000), HOUR);
    assert.equal(lose.why, "stop"); near(lose.r, -1, 0.001);
    const win = openTrade(sig({ dir }), or, 1000, T0);
    step(win, or, dir > 0 ? bar(0, 1000, 1021, 999, 1020) : bar(0, 1000, 1001, 979, 980), HOUR);
    assert.equal(win.why, "objectif"); assert.ok(win.r > 1.9 && win.r < 2);
  }
});

test("stop et objectif dans la même bougie : le stop compte", () => {
  const t = openTrade(sig(), or, 1000, T0);
  step(t, or, bar(0, 1000, 1030, 985, 1020), HOUR);
  assert.equal(t.why, "stop");
});

test("trou de prix : sortie à l'ouverture, perte plus grande que prévu", () => {
  const t = openTrade(sig(), or, 1000, T0);
  step(t, or, bar(5, 970, 975, 965, 970), HOUR);
  assert.ok(t.r < -2.8);
});

test("3 entrées, un seul stop : 1 R perdu au total, jamais plus", () => {
  const t = openTrade(sig({ legs: [{ offset: 0, target: 1 }, { offset: 0.25, target: 2 }, { offset: 0.5, target: 3 }] }), or, 1000, T0);
  step(t, or, bar(0, 1000, 1001, 994, 996), HOUR);
  assert.deepEqual(t.legs.map((l) => l.state), ["ouvert", "ouvert", "ouvert"]);
  step(t, or, bar(1, 996, 997, 989, 990), HOUR);
  near(t.r, -1, 0.01); // les frais de nuit s'ajoutent
  // Objectif touché avant les renforts : ils sont annulés.
  const u = openTrade(sig({ legs: [{ offset: 0, target: 1 }, { offset: 0.5, target: 2 }] }), or, 1000, T0);
  step(u, or, bar(0, 1000, 1011, 999, 1010), HOUR);
  assert.deepEqual(u.legs.map((l) => l.state), ["fini", "annulé"]); assert.ok(u.closedAt);
});

test("une bougie déjà vue ne compte pas deux fois, et le temps maximum ferme", () => {
  const t = openTrade(sig({ holdHours: 2 }), or, 1000, T0);
  step(t, or, bar(0, 1000, 1005, 995, 1001), HOUR); step(t, or, bar(0, 1000, 1030, 900, 1001), HOUR);
  assert.equal(t.closedAt, undefined);
  step(t, or, bar(1, 1001, 1005, 995, 1002), HOUR);
  assert.equal(t.why, "temps");
});

test("les erreurs reçoivent le bon nom", () => {
  const lose = (bars: Candle[]) => { const t = openTrade(sig(), or, 1000, T0); for (const b of bars) step(t, or, b, HOUR); return t; };
  const stop = lose([bar(0, 1000, 1001, 989, 990)]);
  assert.equal(diagnose(stop, [bar(1, 990, 1025, 990, 1020)], "hausse"), "stop trop serré");
  assert.equal(diagnose(stop, [bar(1, 990, 991, 980, 985)], "hausse"), "faux signal");
  assert.equal(diagnose(lose([bar(0, 1000, 1012, 999, 1010), bar(1, 1010, 1010, 985, 990)]), [], "hausse"), "gain rendu");
  const mid = lose([bar(0, 1000, 1005, 999, 1004), bar(1, 1004, 1004, 985, 990)]);
  assert.equal(diagnose(mid, [], "baisse"), "mauvais type de marché"); assert.equal(diagnose(mid, [], "hausse"), "perte normale");
  const manual = openTrade(sig(), or, 1000, T0); closeNow(manual, or, 995, T0 + HOUR);
  assert.equal(diagnose(manual, [], "baisse"), null);
});

test("chaque erreur propose une correction", () => {
  const rs = (mistake: any, n: number, regime: Regime = "hausse") => Array.from({ length: n }, () => ({ r: -1, at: 0, regime, mistake }));
  const ideas = variants(P, [...rs("stop trop serré", 30), ...rs("faux signal", 25, "stagne")]);
  assert.deepEqual(ideas.map((x) => [x.params.stopAtr, x.params.strict, x.params.skip]), [[2.8, false, []], [2, true, []], [2, false, ["hausse"]]]);
});

const oldModel = (x: Partial<Model> = {}): Model => ({ method: "tendance", group: "indice", params: P, status: "validée", weight: 1, train: score([]), test: score([1, 1]), topMistake: null, lesson: "", changed: false, note: null, ...x });

test("sur du hasard, aucune méthode n'est validée partout, et l'apprentissage ne lit pas la fin", () => {
  let ok = 0;
  for (let seed = 1; seed <= 12; seed++) {
    const book = new Map([["nasdaq", prepare(walk(6000, seed * 97, 100))]]);
    for (const m of METHODS) if (learnOne(book, m, "indice").status === "validée") ok++;
  }
  assert.ok(ok <= 12, `${ok} méthodes validées sur 60 avec du hasard pur`);
  const c = walk(6000, 5), end = c.map((b, i) => (i < 4200 ? b : { ...b, o: 100, h: 100, l: 100, c: 100 }));
  const a = learnOne(new Map([["nasdaq", prepare(c)]]), methodOf("elan"), "indice"), b = learnOne(new Map([["nasdaq", prepare(end)]]), methodOf("elan"), "indice");
  assert.deepEqual([a.params, a.train], [b.params, b.train]);
});

test("une méthode qui perd en démo est réduite puis arrêtée, mais pas avant 30 trades", () => {
  // Hausse régulière avec des pauses : la tendance gagne aussi au contrôle.
  const c = walk(6000, 12, 100, 0.004).map((b, i) => { const k = Math.exp(i * 0.0004); return { ...b, o: b.o * k, h: b.h * k, l: b.l * k, c: b.c * k }; });
  const book = new Map([["nasdaq", prepare(c)]]), run = (live: number[]) => learnOne(book, methodOf("tendance"), "indice", undefined, live);
  const w = run([]).weight;
  assert.ok(w > 0);
  assert.equal(run(Array(29).fill(-1)).weight, w);
  assert.equal(run([...Array(16).fill(-1), ...Array(14).fill(1)]).weight, w / 2);
  assert.equal(run(Array(30).fill(-1)).status, "en pause");
});

test("le test sur le passé n'entre pas juste avant une fermeture", () => {
  const c = walk(3000, 9).map((b, i) => ({ ...b, t: T0 + i * 3 * HOUR }));
  assert.equal(backtest(prepare(c), or, methodOf("cassure"), P).length, 0);
});

/** Faux marché : l'or monte sans à-coup, on choisit l'heure. */
function world(models: Partial<Model>[] = [{}]) {
  const dir = mkdtempSync(join(tmpdir(), "trading-")), path = join(dir, "state.json"), sent: string[] = [], charts = new Map<string, Candle[]>(), minute = new Map<string, Candle[]>();
  let now = 0;
  const deps: BotDeps = { path, now: () => now, notify: (t) => sent.push(t), log: () => {}, fetch: async (m, interval): Promise<Chart> => {
    const c = charts.get(m.id);
    if (!c) throw new Error("en panne");
    const live = c.filter((b) => b.t + HOUR <= now), at = Math.min(now, live.at(-1)!.t + HOUR);
    if (interval !== "1h") { const mins = minute.get(m.id) ?? []; return { candles: mins.filter((b) => b.t + 60_000 <= now), price: mins.filter((b) => b.t + 60_000 <= now).at(-1)?.c ?? live.at(-1)!.c, at }; }
    return { candles: live, price: live.at(-1)!.c, at };
  } };
  const ready = (b: TradingBot) => { b.state.learnedAt = now; b.state.models = models.map((x) => oldModel({ group: "matières", ...x })); return b; };
  return { deps, path, sent, charts, minute, ready, set: (t: number) => { now = t; }, get now() { return now; } };
}
/** Trouve une bougie où la méthode donne un signal, pour une vraie série aléatoire. */
function withSignal(id: "tendance" | "cassure" = "cassure") {
  const c = walk(1500, 21, 3000), s = prepare(c), i = c.findIndex((_, k) => k > 600 && signalAt(s, k, methodOf(id), P));
  return { c, i, s: signalAt(s, i, methodOf(id), P)! };
}

test("le bot ouvre un trade, risque 1 % au plus, puis le stop compte même bot éteint", async () => {
  const w = world([{ method: "cassure" }]), { c, i, s } = withSignal();
  w.charts.set("or", c);
  w.set(c[i]!.t + 30 * 60_000);
  const bot = w.ready(new TradingBot(w.deps));
  await bot.start();
  assert.equal(bot.state.open.length, 0);
  w.set(c[i]!.t + HOUR + 60_000);
  await bot.tick();
  const t = bot.state.open[0]!;
  assert.equal(t.dir, s.dir); near(t.riskEur, START * LIMITS.riskPct / 100, 1); assert.ok(exposure(t) * t.riskEur / or.leverage <= START / 2 + 1);
  await bot.tick();
  assert.equal(bot.state.open.length, 1, "pas de doublon sur la même bougie");
  // Redémarrage, avec un stop touché pendant l'arrêt puis un prix revenu.
  const m0 = w.now, far = t.stop - t.dir * 1;
  w.minute.set("or", [{ t: m0 + 60_000, o: t.entry, h: Math.max(t.entry, far), l: Math.min(t.entry, far), c: t.entry, v: 0 }]);
  w.set(m0 + 5 * 60_000);
  const again = new TradingBot(w.deps);
  assert.equal(again.state.open.length, 1);
  await again.start();
  assert.equal(again.state.open.length, 0); near(again.state.balance, START - t.riskEur, 0.5);
  assert.equal(again.state.closed.length, 1); assert.ok(w.sent.some((x) => x.startsWith("❌")));
  assert.equal(JSON.parse(readFileSync(w.path, "utf8")).closed.length, 1);
});

test("une méthode en pause s'entraîne à blanc, sans toucher au solde", async () => {
  const w = world([{ method: "cassure", weight: 0, status: "en pause" }]), { c, i } = withSignal();
  w.charts.set("or", c); w.set(c[i]!.t + 30 * 60_000);
  const bot = w.ready(new TradingBot(w.deps));
  await bot.start(); w.set(c[i]!.t + HOUR + 60_000); await bot.tick();
  assert.equal(bot.state.open[0]!.riskEur, 0); assert.equal(w.sent.length, 0);
  await bot.closeAll();
  assert.equal(bot.state.balance, START); assert.equal(bot.view().closedCount, 0);
});

test("pas d'entrée si le signal est vieux, en pause ou après la perte du jour", async () => {
  for (const mode of ["vieux", "pause", "perte"]) {
    const w = world([{ method: "cassure" }]), { c, i } = withSignal();
    w.charts.set("or", mode === "vieux" ? c.slice(0, i + 1) : c); w.set(c[i]!.t + 30 * 60_000);
    const bot = w.ready(new TradingBot(w.deps));
    await bot.start();
    if (mode === "pause") bot.setPaused(true);
    w.set(c[i]!.t + HOUR + (mode === "vieux" ? 40 : 1) * 60_000);
    bot.state.day.date = new Date(w.now).toISOString().slice(0, 10);
    if (mode === "perte") bot.state.day.start = START * 1.04;
    await bot.tick();
    assert.equal(bot.state.open.length, 0, mode);
    if (mode !== "vieux") assert.equal(bot.state.refusals.length, 1, mode);
  }
});

test("jamais plus de 3 % du compte en jeu, et un marché en panne n'arrête pas les autres", async () => {
  const w = world([{ method: "cassure" }, { method: "cassure", group: "forex" }, { method: "cassure", group: "indice" }]), { c, i } = withSignal();
  for (const m of MARKETS) if (m.group !== "crypto") w.charts.set(m.id, c);
  w.set(c[i]!.t + 30 * 60_000);
  const bot = w.ready(new TradingBot(w.deps));
  await bot.start(); w.set(c[i]!.t + HOUR + 60_000); await bot.tick();
  const risk = bot.state.open.reduce((a, t) => a + t.riskEur, 0);
  assert.ok(bot.state.open.length >= 2 && risk <= START * 0.03 + 1, `${bot.state.open.length} trades, ${risk} €`);
  assert.ok(bot.state.refusals.length > 0);
  assert.equal(bot.view().markets.filter((m) => m.problem).length, 3);
});

test("« Tout fermer » pendant un passage du bot ne compte pas un trade deux fois", async () => {
  const w = world([{ method: "cassure" }]), { c, i } = withSignal();
  w.charts.set("or", c); w.set(c[i]!.t + 30 * 60_000);
  const bot = w.ready(new TradingBot(w.deps));
  await bot.start(); w.set(c[i]!.t + HOUR + 60_000); await bot.tick();
  await Promise.all([bot.tick(), bot.closeAll()]);
  assert.equal(bot.state.closed.length, 1); assert.equal(bot.state.open.length, 0); assert.ok(bot.state.paused);
});

test("la page refuse les autres sites", async () => {
  const w = world(); w.charts.set("or", walk(600)); w.set(T0 + 600 * HOUR);
  const bot = w.ready(new TradingBot(w.deps)); await bot.start();
  const server = serveTrading(0, bot, () => {});
  await new Promise((r) => server.once("listening", r));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    assert.equal((await fetch(`${url}/state`)).status, 200);
    assert.equal((await fetch(`${url}/pause`, { method: "POST", headers: { origin: "http://mechant.example", "x-bot": "1" } })).status, 403);
    assert.equal(bot.state.paused, false);
    assert.equal((await fetch(`${url}/pause`, { method: "POST", headers: { origin: url, "x-bot": "1" } })).status, 200);
    assert.equal(bot.state.paused, true);
    assert.equal((await (await fetch(`${url}/candles?market=or`)).json()).candles.length, 160);
  } finally { server.close(); }
});
