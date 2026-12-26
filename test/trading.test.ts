import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { busiest, prepare, type Regime } from "../src/trading/analysis.ts";
import { START, TradingBot, type BotDeps, type BotTrade } from "../src/trading/bot.ts";
import { allow, LIMITS, newAccount, roll, trips, weekOf, type Sized } from "../src/trading/risk.ts";
import { cut, judge, measure, runPortfolio, runStarts, startDays, until } from "../src/trading/backtest.ts";
import { despike, group, HOUR, marketOf, MARKETS, merge, parseChart, parseQuotes, type Candle, type Chart } from "../src/trading/data.ts";
import { backtest, learnAll, LEARN_EVERY, learnOne, score, variants, type Model } from "../src/trading/learn.ts";
import { parseNews, pickNews, type News } from "../src/trading/news.ts";
import { METHODS, methodOf, signalAt, type Params } from "../src/trading/methods.ts";
import { closeNow, diagnose, exposure, openTrade, step, type Signal } from "../src/trading/trade.ts";
import { accessCode, markRunning, serveTrading } from "../src/trading/web.ts";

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
  assert.deepEqual(c.current, { t: T0 + 3 * HOUR, o: 4, h: 5, l: 4, c: 5, v: 0 }, "la bougie en cours reste à part");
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
  const ready = (b: TradingBot) => { b.state.learnedAt = now; b.state.studied = MARKETS.map((m) => m.id); b.state.models = models.map((x) => oldModel({ group: "matières", ...x })); return b; };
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
  const code = accessCode(join(mkdtempSync(join(tmpdir(), "code-")), "code.txt")), server = serveTrading(0, bot, () => {}, code);
  await new Promise((r) => server.once("listening", r));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`, cookie = `bot_trading=${code}`, post = (h: Record<string, string>) => fetch(`${url}/pause`, { method: "POST", headers: h });
  try {
    assert.equal((await fetch(`${url}/state`)).status, 401);
    assert.equal((await fetch(`${url}/state`, { headers: { cookie: "bot_trading=0000000000000000" } })).status, 401);
    const login = await fetch(`${url}/`); assert.equal(login.status, 401); assert.ok(!(await login.text()).includes(code));
    for (const link of [`/ouvrir/${code}`, `/?code=${code}`]) {
      const open = await fetch(url + link, { redirect: "manual" });
      assert.equal(open.status, 302); assert.match(open.headers.get("set-cookie")!, /HttpOnly; SameSite=Strict/);
    }
    assert.equal((await fetch(`${url}/ouvrir/0000000000000000`, { redirect: "manual" })).status, 401);
    const state = await fetch(`${url}/state`, { headers: { cookie } });
    assert.equal(state.status, 200); assert.ok(!(await state.text()).includes(code));
    assert.equal((await post({ origin: "http://mechant.example", "x-bot": "1", cookie })).status, 403);
    assert.equal((await post({ origin: url, "x-bot": "1" })).status, 401);
    assert.equal(bot.state.paused, false);
    assert.equal((await post({ origin: url, "x-bot": "1", cookie })).status, 200);
    assert.equal(bot.state.paused, true);
    assert.equal((await (await fetch(`${url}/candles?market=or`, { headers: { cookie } })).json()).candles.length, 600);
    assert.equal((await fetch(`${url}/candles?market=or&frame=9h`, { headers: { cookie } })).status, 400);
  } finally { server.close(); }
});

const sized = (x: Partial<Sized> = {}): Sized => ({ ...openTrade(sig(), or, 1000, T0), riskEur: 100, ...x });

test("risque : jour, semaine et arrêt complet se déclenchent une fois et au bon seuil", () => {
  const a = newAccount(10_000, T0);
  assert.deepEqual(trips(a, 9701), []); assert.deepEqual(trips(a, 9700), ["jour"]); assert.deepEqual(trips(a, 9650), []);
  roll(a, 9650, T0 + 24 * HOUR);
  assert.equal(a.day.halted, false); assert.deepEqual(trips(a, 9400), ["semaine"]); // −2,6 % sur ce jour
  roll(a, 9400, T0 + 7 * 24 * HOUR);
  assert.equal(a.week.halted, false); assert.deepEqual(trips(a, 9000), ["jour", "arrêt complet"]);
  assert.equal(weekOf(Date.UTC(2026, 0, 11, 23)), "2026-01-05"); assert.equal(weekOf(Date.UTC(2026, 0, 12)), "2026-01-12");
});

test("risque : un ordre invalide ou qui dépasserait une limite est refusé", () => {
  const a = newAccount(10_000, T0), t = openTrade(sig(), or, 1000, T0), why = (x = a, eq = 10_000, open: Sized[] = [], tr = t, w = 1) => { const v = allow(x, eq, open, tr, or, w); return "why" in v ? v.why : v.risk; };
  assert.equal(why(), 100); assert.equal(why(a, 10_000, [], t, 0.25), 25);
  for (const bad of [{ ...t, entry: NaN }, { ...t, stop: 0 }]) assert.equal(why(a, 10_000, [], bad), "ordre invalide");
  assert.equal(why(a, 10_000, [], t, 0), "ordre invalide"); assert.equal(why(a, 10_000, [], t, 5), "ordre invalide");
  assert.match(String(why(a, 10_000, [], { ...t, stop: 1010 })), /mauvais côté/);
  assert.match(String(why(a, 10_000, [sized()])), /déjà ouvert/);
  const others = ["argent", "petrole", "eurusd"].map((market) => sized({ market }));
  assert.equal(why(a, 10_000, others.slice(0, 2)), 100); assert.match(String(why(a, 10_000, others)), /en jeu/);
  // Déjà −2,5 % aujourd'hui : la mise se réduit pour ne pas casser la limite de 3 %, puis le trade est refusé.
  near(Number(why({ ...a, balance: 9750 }, 9750)), 50); assert.match(String(why({ ...a, balance: 9710 }, 9710)), /dépasser une limite/);
  assert.match(String(why({ ...a, stopped: true })), /arrêt complet/);
  assert.match(String(why({ ...a, week: { ...a.week, halted: true } })), /semaine/);
});

test("arrêt complet : tout est fermé, et seul l'utilisateur peut reprendre", async () => {
  const w = world([{ method: "cassure" }]), { c, i } = withSignal();
  w.charts.set("or", c); w.set(c[i]!.t + 30 * 60_000);
  const bot = w.ready(new TradingBot(w.deps));
  await bot.start(); w.set(c[i]!.t + HOUR + 60_000); await bot.tick();
  assert.equal(bot.state.open.length, 1);
  bot.state.peak = START * 1.2; await bot.tick();
  assert.equal(bot.state.open.length, 0); assert.ok(bot.state.stopped && bot.state.paused); assert.ok(w.sent.some((x) => x.includes("Arrêt complet")));
  assert.ok(new TradingBot(w.deps).state.stopped, "toujours arrêté après un redémarrage");
  bot.setPaused(false); assert.equal(bot.state.stopped, false); near(bot.state.peak, bot.equity());
});

test("prix aberrant : bougie isolée retirée, vrai mouvement gardé, prix refusé puis accepté s'il dure", async () => {
  const c = [bar(0, 100, 101, 99, 100), bar(1, 100, 900, 99, 100), bar(2, 100, 101, 99, 100), bar(3, 150, 151, 149, 150), bar(4, 150, 151, 149, 150), bar(5, 900, 900, 900, 900)];
  assert.deepEqual(despike(c, 30).map((b) => (b.t - T0) / HOUR), [0, 2, 3, 4]);
  const w = world(), d = w.deps, get = d.fetch; let bad = 0;
  w.charts.set("or", walk(600, 5, 3000)); w.set(T0 + 600 * HOUR);
  d.fetch = async (...x) => { const r = await get(...x); return bad ? { ...r, price: bad } : r; };
  const bot = w.ready(new TradingBot(d)); await bot.start();
  const seen = () => bot.view().markets.find((m) => m.id === "or")!, before = seen().price; bad = 99_999;
  w.set(w.now + HOUR + 60_000); await bot.tick();
  assert.equal(seen().price, before); assert.match(seen().problem!, /aberrant/);
  w.set(w.now + 11 * 60_000); await bot.tick();
  assert.equal(seen().price, 99_999);
});

test("un marché en panne au premier lancement est étudié dès son retour", async () => {
  const w = world(); w.charts.set("or", walk(1500, 5, 3000)); w.set(T0 + 1500 * HOUR);
  const bot = new TradingBot(w.deps);
  await assert.rejects(bot.learn(), /pas encore chargés/); assert.equal(bot.state.learnedAt, 0);
  await bot.start();
  assert.deepEqual([...new Set(bot.state.models.map((m) => m.group))], ["matières"]);
  for (let k = 0; k < 16; k++) { w.set(w.now + 60_000); await bot.tick(); }
  assert.ok(w.sent.some((x) => x.includes("Prix absents")));
  w.charts.set("btc", walk(1500, 6)); w.set(w.now + 11 * 60_000); await bot.tick();
  assert.equal(bot.state.models.filter((m) => m.group === "crypto").length, 5); assert.equal(bot.state.models.filter((m) => m.group === "matières").length, 5);
  assert.ok(w.sent.some((x) => x.includes("Prix revenus")));
});

test("fichier abîmé : la dernière sauvegarde est reprise, en pause", async () => {
  const w = world(); w.charts.set("or", walk(600)); w.set(Date.now());
  const bot = w.ready(new TradingBot(w.deps)); bot.state.balance = 9876; bot.setPaused(false); bot.setPaused(false);
  writeFileSync(w.path, '{"version":1,"bal');
  const again = new TradingBot(w.deps);
  assert.equal(again.state.balance, 9876); assert.ok(again.state.paused); assert.ok(existsSync(`${w.path}.abime`)); assert.equal(w.sent.length, 1);
  writeFileSync(w.path, "x"); writeFileSync(`${w.path}.sauvegarde1`, "x");
  assert.throws(() => new TradingBot(w.deps), /illisibles/);
});

test("un trade annoncé est déjà enregistré, et 5 pannes de suite préviennent une seule fois", async () => {
  const w = world([{ method: "cassure" }]), { c, i } = withSignal();
  w.charts.set("or", c); w.set(c[i]!.t + 30 * 60_000);
  let saved = -1; const d = { ...w.deps, notify: (t: string) => { w.sent.push(t); if (t.startsWith("📈")) saved = JSON.parse(readFileSync(w.path, "utf8")).open.length; } };
  const bot = w.ready(new TradingBot(d)); await bot.start(); w.set(c[i]!.t + HOUR + 60_000); await bot.tick();
  assert.equal(saved, 1);
  for (let k = 0; k < 9; k++) bot.failed(new Error("panne"));
  assert.equal(w.sent.filter((x) => x.startsWith("🚨")).length, 1);
});

test("backtest : ne lit jamais le futur, donne deux fois le même résultat, et compte chaque euro", async () => {
  const c = walk(13_000, 31, 3000, 0.006), book = (x: Candle[]) => new Map([["or", prepare(x)]]), models: Partial<Model>[] = [{ method: "cassure" }, { method: "elan" }];
  const cuts: number[] = [], learn: any = async (b: Map<string, any>) => { cuts.push(b.get("or").c.at(-1).t); return models.map((m) => oldModel({ group: "matières", ...m })); };
  const a = await runPortfolio(book(c), 10_000, undefined, learn), again = await runPortfolio(book(c), 10_000, undefined, learn);
  assert.deepEqual(a, again); assert.ok(a.trades > 10);
  cuts.slice(0, a.learnings).forEach((t, k) => assert.equal(t + HOUR, a.from + k * LEARN_EVERY, "l'apprentissage voit exactement le passé"));
  const n = 11_000, short = await runPortfolio(book(c.slice(0, n)), 10_000, undefined, learn), same = short.curve.slice(0, -3);
  assert.deepEqual(a.curve.slice(0, same.length), same);
  assert.equal(a.spread.reduce((x, y) => x + y.n, 0), a.trades); assert.equal(a.longs + a.shorts, a.trades);
  assert.equal(until(prepare(c), c[500]!.t), 500); assert.equal(cut(prepare(c), 500).c.length, 500);
});

test("mesures du backtest, vérifiées à la main", () => {
  const day = 24 * HOUR, t = (r: number, dir: 1 | -1 = 1): Sized => ({ ...sized(), r, dir, closedAt: T0, why: "stop" });
  const m = measure([[0, 100], [day, 110], [2 * day, 99]], 10, [t(2), t(-1, -1), t(-1)]);
  near(m.worstDay, -10); near(m.profitFactor!, 1); assert.deepEqual([m.trades, m.won, m.longs, m.shorts], [3, 1, 2, 1]); near(m.sharpe!, 0, 1e-9); assert.equal(m.worst.length, 2);
  const flat = measure([[0, 100], [day, 100]], 0, []); assert.deepEqual([flat.sharpe, flat.sortino, flat.profitFactor], [null, null, null]);
});

test("prix en direct : la bougie en cours s'affiche, mais ne sert jamais à décider", async () => {
  const w = world(), end = T0 + 600 * HOUR; w.set(end + 5 * 60_000);
  const min = (k: number, p: number): Candle => ({ t: end + k * 60_000, o: p, h: p + 2, l: p - 2, c: p + 1, v: 1 });
  w.charts.set("or", walk(601, 5, 3000)); w.minute.set("or", [min(0, 3000), min(1, 3010), min(2, 2990)]);
  const bot = w.ready(new TradingBot(w.deps)); await bot.start();
  const h = await bot.liveCandles("or", "1h"), last = h.candles.at(-1)!;
  assert.deepEqual([last.t, last.o, last.h, last.l, last.c], [end, 3000, 3012, 2988, 2991]); assert.ok(h.live);
  assert.equal(bot.book.get("or")!.c.at(-1)!.t, end - HOUR);
  assert.equal((await bot.liveCandles("or", "1m")).candles.length, 3);
  await assert.rejects(bot.liveCandles("xxx", "1h"), /inconnu/);
  assert.deepEqual(group([bar(0, 1, 5, 1, 2), bar(1, 2, 9, 0, 3), bar(4, 3, 3, 3, 3)], 4 * HOUR).map((b) => [b.o, b.h, b.l, b.c, b.v]), [[1, 9, 0, 3, 2], [3, 3, 3, 3, 1]]);
});

test("actualités : seuls les vrais liens https sont gardés", () => {
  const n = (link: string) => ({ title: "T", publisher: "P", link, providerPublishTime: 5 });
  assert.deepEqual(parseNews({ news: [n("https://a.fr/x"), n("javascript:alert(1)"), n("http://a.fr"), { title: 3 }] }, "fr"), [{ title: "T", source: "P", link: "https://a.fr/x", at: 5000, lang: "fr" }]);
  assert.deepEqual(parseNews({}, "fr"), []);
});
test("actualités : récentes, sur le bon marché, sans doublon, le français d'abord", () => {
  const D = 24 * HOUR, n = (title: string, days: number, lang: "fr" | "en" = "fr", link = title): News => ({ title, source: "", link, at: T0 - days * D, lang });
  const list = [n("Gold jumps", 0, "en"), n("L’or progresse", 3), n("Bitcoin chute", 1), n("Buy or sell this stock", 0, "en"), n("Les lingots s'arrachent", 2), n("L’or progresse", 3, "fr", "autre lien"), n("L’or en 2025", 40)];
  assert.deepEqual(pickNews(list, "or", T0).map((x) => x.title), ["Les lingots s'arrachent", "L’or progresse", "Gold jumps"]);
  for (const m of MARKETS) assert.deepEqual(pickNews([], m.id, T0), []); // chaque marché a son sujet
});

test("actualités : gardées 10 minutes, et une panne est réessayée une minute plus tard", async () => {
  const w = world(), MIN = 60_000; let asked = 0, down = false;
  const bot = new TradingBot({ ...w.deps, news: async () => { asked++; if (down) throw new Error("panne"); return [{ title: `Titre ${asked}`, source: "", link: "https://a.fr", at: T0, lang: "fr" }]; } });
  const at = async (t: number) => { w.set(T0 + t); return (await bot.news("or"))[0]?.title; };
  assert.equal(await at(0), "Titre 1"); assert.equal(await at(9 * MIN), "Titre 1");
  down = true; assert.equal(await at(11 * MIN), "Titre 1"); // panne : l'ancienne liste reste
  down = false; assert.equal(await at(11 * MIN + 30_000), "Titre 1"); assert.equal(await at(12 * MIN), "Titre 3");
  assert.deepEqual(await bot.news("inconnu"), []);
});
test("zone la plus échangée : au prix où le volume est le plus gros, et rien si trop d'heures n'ont pas de volume", () => {
  const bar = (i: number, p: number, v: number): Candle => ({ t: T0 + i * HOUR, o: p, h: p + 0.5, l: p - 0.5, c: p, v });
  const c = Array.from({ length: 120 }, (_, i) => bar(i, 100 + (i % 40), i % 40 === 25 ? 900 : 100)), z = busiest(c)!;
  assert.ok(z.from <= 125 && z.to >= 125, `${z.from} à ${z.to}`);
  assert.ok(busiest(c.map((b, i) => (i % 10 ? b : { ...b, v: 0 })))); // 1 heure sur 10 sans volume : encore fiable
  assert.equal(busiest(c.map((b, i) => (i % 2 ? b : { ...b, v: 0 }))), null); // cryptos
  assert.equal(busiest(c.map((b) => ({ ...b, v: 0 }))), null); // forex
  assert.equal(busiest([]), null);
});
test("jamais de blocage silencieux : sans trade ouvert, le bot peut trader ou se déclare arrêté", () => {
  const t = openTrade(sig(), or, 1000, T0);
  for (let equity = 10_000; equity > 8_900; equity -= 0.5) for (const weight of [1, 0.25, 0.125]) {
    // Nouveau jour, nouvelle semaine : seule la baisse depuis le plus haut compte encore.
    const a = { ...newAccount(equity, T0), peak: 10_000 }, stopped = trips(a, equity).includes("arrêt complet"), v = allow(a, equity, [], t, or, weight);
    assert.equal("risk" in v, !stopped, `compte ${equity}, poids ${weight} : ${JSON.stringify(v)}`);
    if ("risk" in v) assert.ok(equity - v.risk >= 9000 - 1e-6 && v.risk > 0);
    if (equity <= 9000) assert.ok(stopped);
    if (equity >= 9050) assert.ok(!stopped);
  }
});

test("la minute perdue au changement de journée est relue", async () => {
  const w = world([{ method: "cassure" }]), { c, i } = withSignal(), asked: string[] = [];
  w.charts.set("or", c); w.set(c[i]!.t + 30 * 60_000);
  const bot = w.ready(new TradingBot(w.deps));
  await bot.start(); w.set(c[i]!.t + HOUR + 60_000); await bot.tick();
  const t = bot.state.open[0]!, m0 = w.now, get = w.deps.fetch, hit: Candle = { t: m0 + 60_000, o: t.entry, h: Math.max(t.entry, t.stop), l: Math.min(t.entry, t.stop), c: t.entry, v: 0 }, after: Candle = { ...hit, t: m0 + 4 * 60_000, h: t.entry, l: t.entry };
  // La lecture courte ne commence qu'après la minute où le stop a été touché.
  w.deps.fetch = async (m, interval, range) => { if (interval !== "1m") return get(m, interval, range); asked.push(range); return { candles: range === "1d" ? [after] : [hit, after], price: t.entry, at: w.now }; };
  w.set(m0 + 5 * 60_000); await bot.tick();
  assert.ok(asked.includes("5d")); assert.equal(bot.state.open.length, 0); assert.equal(bot.state.closed[0]!.why, "stop");
});

test("bougies d'une minute absentes alors que le prix avance : les heures terminées font jouer le stop", async () => {
  const w = world([{ method: "cassure" }]), { c, i } = withSignal(), get = w.deps.fetch; let mute = false;
  w.deps.fetch = async (m, interval, range) => interval !== "1h" && mute ? { candles: [], price: c[i]!.c, at: w.now } : get(m, interval, range);
  w.charts.set("or", c); w.set(c[i]!.t + 30 * 60_000);
  const bot = w.ready(new TradingBot(w.deps));
  await bot.start(); w.set(c[i]!.t + HOUR + 60_000); await bot.tick(); mute = true;
  const t = bot.state.open[0]!, next = (k: number, hit: boolean): Candle => ({ t: c[i]!.t + k * HOUR, o: t.entry, h: hit ? Math.max(t.entry, t.stop) : t.entry, l: hit ? Math.min(t.entry, t.stop) : t.entry, c: t.entry, v: 1 });
  w.charts.set("or", [...c.slice(0, i + 1), next(1, false), next(2, true), next(3, false)]);
  for (let k = 2; k <= 4; k++) for (const min of [1, 3]) { w.set(c[i]!.t + k * HOUR + min * 60_000); await bot.tick(); }
  assert.equal(bot.state.open.filter((x) => x.id === t.id).length, 0); const done = bot.state.closed.find((x) => x.id === t.id)!; assert.deepEqual([done.why, done.closedAt], ["stop", c[i]!.t + 3 * HOUR]);
});

test("un arrêt brutal est reconnu au démarrage suivant, un arrêt normal non", () => {
  const path = join(mkdtempSync(join(tmpdir(), "marche-")), "en-marche");
  assert.equal(markRunning(path).crashed, false);
  const again = markRunning(path); assert.equal(again.crashed, true);
  again.clean(); assert.equal(markRunning(path).crashed, false);
});

test("backtest : l'apprentissage reçoit les résultats déjà obtenus, et chaque refus a sa raison", async () => {
  const seen: number[] = [], learn: any = async (_: unknown, __: unknown, live: (m: string, g: string) => number[]) => { seen.push(live("cassure", "matières").length); return [oldModel({ method: "cassure", group: "matières", weight: 0.25 })]; };
  const r = await runPortfolio(new Map([["or", prepare(walk(13_000, 31, 3000, 0.006))]]), 10_000, undefined, learn);
  assert.equal(seen[0], 0); assert.ok(seen.at(-1)! > 0); assert.deepEqual(seen, [...seen].sort((a, b) => a - b));
  assert.ok(r.lastTradeAt! <= r.to); assert.ok(Object.keys(r.refusals).every((k) => k.length > 5));
});

test("verdict du backtest : une seule bonne période ne prouve rien", async () => {
  const r = (pct: number, x = {}) => ({ start: 100, end: 100 + pct, trades: 150, t: 2.5, stoppedAt: null, ...x }), all = (l: number[]) => l.map((p) => r(p));
  assert.equal(judge(all([12, 11, 1, -2, -6, -9])), "perdant");
  assert.equal(judge(all([12, 11, 5, 4, 3, -9])), "pas prouvé");
  assert.equal(judge(all([12, 11, 5, 4, 3, 2])), "solide");
  // Les essais courts ont peu de trades : seul le plus long doit en avoir 100 et écarter la chance.
  assert.equal(judge([r(12), r(3, { trades: 30, t: 0.4 }), r(4), r(5)]), "solide");
  for (const bad of [{ trades: 40 }, { t: 1.2 }, { stoppedAt: 5 }]) assert.equal(judge([r(12, bad), r(11), r(5), r(4)]), "pas prouvé");
  assert.equal(judge([r(12), r(3), r(4), r(5, { stoppedAt: 5 })]), "pas prouvé"); assert.equal(judge([r(12)]), "pas prouvé");
  const D = 24 * HOUR;
  assert.deepEqual(startDays(60 * D), [0]); assert.deepEqual(startDays(456 * D), [0, 70, 140, 217, 287, 364]);
  assert.ok(startDays(456 * D).every((d) => d % 7 === 0 && 456 - d >= 91));
});

test("backtest : partager l'apprentissage entre les départs ne change aucun chiffre", async () => {
  const book = new Map([["or", prepare(walk(8760 + 115 * 24, 31, 3000, 0.006))]]), f = await runStarts(book, 10_000), days = startDays(115 * 24 * HOUR);
  assert.equal(f.starts.length, days.length); assert.ok(days.length > 1);
  for (const [k, d] of days.entries()) {
    const alone = await runPortfolio(book, 10_000, undefined, ((b: any, o: any, l: any) => learnAll(b, o, l)) as typeof learnAll, d);
    assert.deepEqual([f.starts[k]!.pct, f.starts[k]!.trades, f.starts[k]!.curve], [(alone.end / alone.start - 1) * 100, alone.trades, alone.curve]);
  }
});

test("backtest : les essais à blanc instruisent le bot sans toucher au compte, et un marché attend un an de prix", async () => {
  const seen: number[] = [], dry: any = async (_: unknown, __: unknown, live: (m: string, g: string) => number[]) => { seen.push(live("cassure", "matières").length); return [oldModel({ method: "cassure", group: "matières", weight: 0 })]; };
  const c = walk(13_000, 31, 3000, 0.006), r = await runPortfolio(new Map([["or", prepare(c)]]), 10_000, undefined, dry);
  assert.equal(r.trades, 0); assert.equal(r.end, 10_000); assert.ok(seen.at(-1)! > 20);
  // L'argent arrive 100 jours après l'or : il n'est étudié qu'un an après son premier prix.
  const books: string[][] = [], late: any = async (b: Map<string, unknown>) => { books.push([...b.keys()]); return []; };
  await runPortfolio(new Map([["or", prepare(c)], ["argent", prepare(c.slice(2400))]]), 10_000, undefined, late);
  assert.equal(books.findIndex((b) => b.includes("argent")), Math.ceil(100 / 7));
});

/** Prix du passé rejoués en direct : à chaque heure, l'ouverture, les deux extrêmes, puis la fermeture. */
function replay(c: Candle[]) {
  const w = world(), MIN = 60_000, index = new Map(c.map((b, i) => [b.t, i]));
  w.deps.fetch = async (m, interval): Promise<Chart> => {
    if (m.id !== "or") throw new Error("en panne");
    const i = index.get(Math.floor(w.now / HOUR) * HOUR)!, price = c[i]!.o;
    if (interval === "1h") return { candles: c.slice(0, i), price, at: w.now };
    const flat = (t: number, p: number): Candle => ({ t, o: p, h: p, l: p, c: p, v: 0 });
    return { price, at: w.now, candles: [...c.slice(i - 30, i).flatMap((b) => [flat(b.t + MIN, b.o), flat(b.t + 20 * MIN, b.c > b.o ? b.l : b.h), flat(b.t + 40 * MIN, b.c > b.o ? b.h : b.l), flat(b.t + 59 * MIN, b.c)]), flat(c[i]!.t, price)] };
  };
  return w;
}
test("le bot en direct et le backtest prennent les mêmes trades", async () => {
  const c = walk(8760 + 40 * 24, 77, 3000, 0.006), models = [oldModel({ method: "cassure", group: "matières", weight: 0.25 }), oldModel({ method: "elan", group: "matières", weight: 0.25 })];
  const w = replay(c), from = c[8760]!.t, live: BotTrade[] = [];
  w.set(from);
  const bot = new TradingBot(w.deps); bot.state.studied = MARKETS.map((m) => m.id); bot.state.models = models; bot.state.learnedAt = Infinity;
  await bot.start();
  for (let t = from + HOUR; t < c.at(-1)!.t; t += HOUR) { w.set(t + 60_000); await bot.tick(); }
  live.push(...bot.state.closed.filter((t) => t.riskEur > 0));
  const r = await runPortfolio(new Map([["or", prepare(c.slice(0, -1))]]), 10_000, undefined, (async () => models) as any);
  assert.ok(live.length > 8, `${live.length} trades`); assert.ok(Math.abs(r.trades - live.length) <= 1, `${r.trades} contre ${live.length}`);
  assert.ok(Math.abs(r.end - bot.equity()) < 60, `${r.end} contre ${bot.equity()}`);
});

test("prix groupés : un marché absent ou aberrant est relu seul, une panne revient à la lecture un par un", async () => {
  const raw = { spark: { result: [{ symbol: "GC=F", response: [{ meta: { regularMarketPrice: 3000, regularMarketTime: 100 } }] }, { symbol: "??", response: [{ meta: { regularMarketPrice: 1, regularMarketTime: 100 } }] }, { symbol: "SI=F", response: [{ meta: {} }] }] } };
  assert.deepEqual([...parseQuotes(raw)], [["or", { price: 3000, at: 100_000 }]]); assert.throws(() => parseQuotes({}), /aucun prix/);
  const w = world(), c = walk(600, 5, 3000), asked: string[] = []; w.charts.set("or", c); w.charts.set("argent", c); w.set(c[500]!.t + 30 * 60_000);
  const one = w.deps.fetch; w.deps.fetch = (m, i, r) => { asked.push(m.id); return one(m, i, r); };
  let answer: () => Map<string, { price: number; at: number }> = () => new Map([["or", { price: 3001, at: w.now }], ["argent", { price: 9, at: w.now }]]);
  w.deps.quotes = async () => answer();
  const bot = w.ready(new TradingBot(w.deps)); await bot.start(); const price = (id: string) => bot.view().markets.find((m) => m.id === id)!.price;
  asked.length = 0; w.set(w.now + 60_000); await bot.tick();
  assert.equal(price("or"), 3001); assert.ok(!asked.includes("or"), "déjà reçu avec les autres"); assert.ok(asked.includes("argent"), "prix aberrant : relu seul"); assert.notEqual(price("argent"), 9);
  answer = () => { throw new Error("panne"); }; asked.length = 0; w.set(w.now + 60_000); await bot.tick();
  assert.ok(asked.includes("or") && asked.includes("argent"));
});

test("marché fermé ou essai à blanc : relu toutes les 10 minutes, sans rater le stop", async () => {
  const w = world([{ method: "cassure", weight: 0, status: "en pause" }]), { c, i } = withSignal(); w.charts.set("or", c); w.set(c[i]!.t + 30 * 60_000);
  const bot = w.ready(new TradingBot(w.deps)); await bot.start(); w.set(c[i]!.t + HOUR + 60_000); await bot.tick();
  const t = bot.state.open[0]!, m0 = w.now, one = w.deps.fetch; let reads = 0; assert.equal(t.riskEur, 0);
  w.deps.quotes = async () => new Map([["or", { price: t.entry, at: w.now }]]); w.deps.fetch = (m, k, r) => { if (m.id === "or" && k === "1m") reads++; return one(m, k, r); };
  w.minute.set("or", [{ t: m0, o: t.entry, h: t.entry, l: t.entry, c: t.entry, v: 0 }, { t: m0 + 2 * 60_000, o: t.entry, h: Math.max(t.entry, t.stop), l: Math.min(t.entry, t.stop), c: t.entry, v: 0 }]);
  for (let k = 1; k <= 12; k++) { w.set(m0 + k * 60_000); await bot.tick(); }
  assert.ok(reads >= 1 && reads <= 3, `${reads} lectures`); assert.equal(bot.state.closed[0]?.why, "stop");
});

test("le backtest reste affiché après un redémarrage, un ancien format est ignoré", async () => {
  const w = world(); w.charts.set("or", walk(8760 + 40 * 24, 31, 3000, 0.006)); w.set(T0 + (8760 + 40 * 24) * HOUR);
  const bot = w.ready(new TradingBot(w.deps)); await bot.start(); await bot.backtest();
  assert.equal(bot.report!.at, w.now); assert.deepEqual(new TradingBot(w.deps).report, bot.report);
  const file = join(w.path, "..", "backtest.json"); writeFileSync(file, JSON.stringify({ version: 1, report: {} })); assert.equal(new TradingBot(w.deps).report, null);
  writeFileSync(file, "abîmé"); assert.equal(new TradingBot(w.deps).report, null);
});

test("une panne passagère d'un graphique ne crie pas au loup, une panne qui dure est signalée", async () => {
  const w = world([{ method: "cassure" }]), { c, i } = withSignal(); w.charts.set("or", c); w.set(c[i]!.t + 30 * 60_000);
  w.deps.quotes = async () => new Map([["or", { price: c[i]!.c, at: w.now }]]);
  const bot = w.ready(new TradingBot(w.deps)), one = w.deps.fetch, or = () => bot.view().markets.find((m) => m.id === "or")!, minutes = async (n: number) => { for (let k = 0; k < n; k++) { w.set(w.now + 60_000); await bot.tick(); } };
  await bot.start();
  w.deps.fetch = async () => { throw new Error("en panne"); }; await bot.liveCandles("or", "5m"); assert.equal(or().problem, "en panne");
  w.deps.fetch = one; await minutes(18);
  assert.equal(or().problem, null); assert.ok(!w.sent.some((t) => /absents.*\bOr\b/.test(t)));
  // Le trade ouvert n'est plus suivi : les prix groupés arrivent, mais le stop n'est plus surveillé.
  w.set(c[i]!.t + HOUR + 60_000); await bot.tick(); assert.ok(bot.state.open[0]!.riskEur > 0);
  w.deps.fetch = async (m, k, r) => { if (m.id === "or") throw new Error("en panne"); return one(m, k, r); }; await minutes(18);
  assert.equal(w.sent.filter((t) => /absents.*\bOr\b/.test(t)).length, 1);
  w.deps.fetch = one; await minutes(2); assert.ok(w.sent.some((t) => /revenus.*\bOr\b/.test(t)));
});

test("les vrais trades restent visibles même après des centaines d'essais à blanc", () => {
  const w = world(), bot = w.ready(new TradingBot(w.deps)), { c, i, s } = withSignal();
  const add = (k: number, riskEur: number) => { const t: BotTrade = { ...openTrade(s, or, c[i]!.c, c[i]!.t + k * HOUR), id: `t${k}`, riskEur }; closeNow(t, or, c[i]!.c, c[i]!.t + (k + 1) * HOUR); bot.state.closed.push(t); };
  add(0, 100); for (let k = 1; k <= 300; k++) add(k, 0); add(301, 100);
  const shown = bot.view().closed; assert.deepEqual([shown[0]!.id, shown.at(-1)!.id, shown.length], ["t301", "t0", 42]);
  assert.ok(shown.every((t, k) => !k || t.closedAt! <= shown[k - 1]!.closedAt!));
});

test("backtest : après l'arrêt complet, plus rien ne se passe", async () => {
  const lose: any = async () => [oldModel({ method: "cassure", group: "matières" }), oldModel({ method: "tendance", group: "matières" })], c = walk(8760 + 300 * 24, 5, 3000, 0.006);
  const r = await runPortfolio(new Map([["or", prepare(c)]]), 10_000, undefined, lose);
  assert.ok(r.stoppedAt! > r.from && r.stoppedAt! < r.to - 30 * 24 * HOUR, "la série choisie doit finir en arrêt complet");
  assert.equal(r.refusals["arrêt complet : le compte a trop baissé"], undefined); assert.ok(r.lastTradeAt! <= r.stoppedAt!);
  assert.deepEqual(r.curve.at(-1), [r.to, r.end]); assert.ok(r.curve.every(([t, v], k) => !k || (t > r.curve[k - 1]![0] && (t <= r.stoppedAt! || v === r.end))));
  assert.ok(r.end > 8900 && r.end < 10_000 * 1.5, `${r.end}`);
});
