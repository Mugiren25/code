import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { busiest, prepare } from "../src/trading/analysis.ts";
import { FAILED, runPortfolio } from "../src/trading/backtest.ts";
import { START, TradingBot, type BotDeps } from "../src/trading/bot.ts";
import { DAY, despike, group, HOUR, marketOf, MARKETS, merge, parseChart, parseQuotes, type Candle, type Chart } from "../src/trading/data.ts";
import { RULES, wave, type Rules } from "../src/trading/elan.ts";
import { parseNews, pickNews, type News } from "../src/trading/news.ts";
import { allow, ELAN_LIMITS, LIMITS, newAccount, roll, trips, weekOf, type Sized } from "../src/trading/risk.ts";
import { eur, num } from "../src/trading/text.ts";
import { openTrade, step, type Signal } from "../src/trading/trade.ts";
import { accessCode, markRunning, serveTrading } from "../src/trading/web.ts";

const T0 = Date.UTC(2026, 0, 5), MIN = 60_000, or = marketOf("or"), four = RULES[0] as Rules, near = (a: number, b: number, e = 1e-6) => assert.ok(Math.abs(a - b) < e, `${a} ≠ ${b}`);
const bar = (i: number, o: number, h: number, l: number, c: number): Candle => ({ t: T0 + i * HOUR, o, h, l, c, v: 1 });
/** Prix aléatoires mais toujours identiques. */
function walk(n: number, seed = 1, start = 100, vol = 0.004) {
  let x = seed, p = start;
  const rnd = () => (x = (x * 16807) % 2147483647) / 2147483647;
  return Array.from({ length: n }, (_, i) => { const o = p; p *= 1 + (rnd() - 0.5) * 2 * vol; return bar(i, o, Math.max(o, p) * (1 + rnd() * vol / 2), Math.min(o, p) * (1 - rnd() * vol / 2), p); });
}
const sig = (x: Partial<Signal> = {}): Signal => ({ method: "tendance", dir: 1, reason: "", stopDist: 10, holdHours: 48, legs: [{ offset: 0, target: 2 }], ...x });

test("Yahoo : trous retirés, bougie en cours ignorée, doublons fusionnés", () => {
  const s = T0 / 1000, raw = { chart: { result: [{ meta: { regularMarketPrice: 5, regularMarketTime: s + 3 * 3600 + 60 }, timestamp: [s, s + 3600, s + 7200, s + 7300, s + 10800], indicators: { quote: [{ open: [1, null, 2, 3, 4], high: [2, null, 3, 4, 5], low: [1, null, 2, 1, 4], close: [2, null, 3, 3, 5], volume: [1, null, 1, 2, null] }] } }] } };
  const c = parseChart(raw, HOUR);
  assert.deepEqual(c.current, { t: T0 + 3 * HOUR, o: 4, h: 5, l: 4, c: 5, v: 0 }, "la bougie en cours reste à part");
  assert.deepEqual(c.candles, [{ t: T0, o: 1, h: 2, l: 1, c: 2, v: 1 }, { t: T0 + 2 * HOUR, o: 2, h: 4, l: 1, c: 3, v: 3 }]);
  assert.throws(() => parseChart({ chart: { result: null } }, HOUR), /prix absent/);
  assert.deepEqual(merge([bar(0, 1, 1, 1, 1), bar(1, 1, 1, 1, 1)], [bar(1, 2, 2, 2, 2)]).map((x) => x.o), [1, 2]);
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

/** Marché fabriqué heure par heure, autour de 100 (ou de `p`). `go(d)` = une heure qui avance de `d`, avec ses mèches et son volume. */
function maker(p = 100) {
  const c: Candle[] = [], k = p / 100; let x = p;
  const go = (d = 0.001, up = 0.5, down = 0.5, v = 100) => { const o = x; x += d * k; c.push({ t: T0 + c.length * HOUR, o, h: Math.max(o, x) + up * k, l: Math.min(o, x) - down * k, c: x, v }); };
  const calm = (n: number, d?: number) => { for (let i = 0; i < n; i++) go(d); };
  /** Quatre heures : trois calmes, puis un bond qui finit tout au bout. C'est une bougie d'élan en 1 h comme en 4 h. */
  const jump = (d: number) => { calm(3, 0); if (d > 0) go(d, 0.1, 0, 300); else go(d, 0, 0.1, 300); };
  return { c, go, calm, jump, end: () => T0 + c.length * HOUR };
}
/** Recul nécessaire aux moyennes, dont 50 journées de semaine. La bougie d'élan des essais finit ensuite un mardi à 4 h UTC. */
const CALM = 78 * 24, SIGNAL = T0 + (CALM + 4) * HOUR;
const rising = (after = 60, p = 100) => { const k = maker(p); k.calm(CALM); k.jump(2.9); k.calm(after); return k; };
/** Le même marché, puis une hausse, une pause, et une bougie d'élan rouge qui reste au-dessus du stop. */
const turning = (p = 100) => { const k = rising(0, p); k.calm(60, 0.03); k.calm(84, 0); k.jump(-2.4); const at = k.end(); k.calm(40, 0); return { c: k.c, at }; };

/** Faux marchés : une bougie d'une heure couvre l'instant présent, sinon le marché est fermé. On choisit l'heure. */
function world() {
  const dir = mkdtempSync(join(tmpdir(), "trading-")), path = join(dir, "state.json"), sent: string[] = [], logs: string[] = [], charts = new Map<string, Candle[]>(), minute = new Map<string, Candle[]>();
  let now = 0;
  const deps: BotDeps = { path, now: () => now, notify: (t) => sent.push(t), log: (t) => logs.push(t), fetch: async (m, interval): Promise<Chart> => {
    const c = charts.get(m.id);
    if (!c) throw new Error("en panne");
    const done = c.filter((b) => b.t + HOUR <= now), live = c.find((b) => b.t <= now && b.t + HOUR > now), last = done.at(-1)!, mins = (minute.get(m.id) ?? []).filter((b) => b.t + MIN <= now);
    return { candles: interval === "1h" ? done : mins, price: (interval !== "1h" && mins.at(-1)?.c) || (live ? live.o : last.c), at: live ? now : last.t + HOUR - 1 };
  } };
  const open = async () => { const b = new TradingBot(deps); await b.start(); return b; };
  /** Avance d'heure en heure, une minute après chaque heure ronde. */
  const until = async (b: TradingBot, end: number) => { for (let t = Math.floor(now / HOUR) * HOUR + HOUR; t + MIN <= end; t += HOUR) { now = t + MIN; await b.tick(); } now = Math.max(now, end); };
  return { deps, path, sent, logs, charts, minute, open, until, set: (t: number) => { now = t; }, get now() { return now; } };
}
/** Un marché suivi par le bot 4 h seulement, juste avant et juste après sa bougie d'élan. */
async function bought(c = rising().c, id = "petrole") {
  const w = world(); w.charts.set(id, c); w.set(SIGNAL - 30 * MIN);
  const bot = await w.open(); await bot.tick(); await w.until(bot, SIGNAL + 2 * MIN);
  return { w, bot, t: bot.state.open[0]! };
}

test("bougie d'élan : achat au prix suivant, stop à 1,5 ATR, 0,1 % du compte en jeu, et une seule fois", async () => {
  const k = rising(), w = world(); w.charts.set("petrole", k.c); w.set(SIGNAL - 30 * MIN);
  const bot = await w.open(); await bot.tick(); assert.equal(bot.state.open.length, 0, "la bougie n'est pas finie");
  await w.until(bot, SIGNAL + 2 * MIN);
  const t = bot.state.open[0]!, atr = wave(four, prepare(k.c.slice(0, CALM + 4)), "matières", SIGNAL).atr.at(-1)!;
  assert.deepEqual([bot.state.open.length, t.market, t.method, t.dir, t.entry, t.openedAt], [1, "petrole", "4h", 1, k.c[CALM + 4]!.o, SIGNAL + MIN]);
  near(t.entry - t.stop, 1.5 * atr); near(t.riskEur, START * 0.001); assert.deepEqual([t.deadline, t.legs[0]!.target], [undefined, undefined]);
  assert.equal(w.sent.filter((x) => x.startsWith("📈")).length, 1); assert.match(w.sent.find((x) => x.startsWith("📈"))!, /Achat Pétrole.*stop.*risque 10,00 €.*Bot 4 h[\s\S]*Bougie d'élan verte/);
  await w.until(bot, SIGNAL + 9 * HOUR); assert.equal(bot.state.open.length, 1, "pas de doublon");
});

test("le stop compte même bot éteint, et le solde suit", async () => {
  const { w, bot, t } = await bought(), m0 = w.now;
  w.minute.set("petrole", [{ t: SIGNAL + 3 * MIN, o: t.entry, h: t.entry, l: t.stop - 0.1, c: t.entry, v: 0 }]); w.set(m0 + 5 * MIN);
  const again = await w.open(); assert.equal(bot.state.open.length, 1);
  assert.equal(again.state.open.length, 0); assert.equal(again.state.closed[0]!.why, "stop"); near(again.state.balance, START - t.riskEur, 0.01);
  assert.ok(w.sent.some((x) => x.startsWith("❌"))); assert.equal(JSON.parse(readFileSync(w.path, "utf8")).closed.length, 1);
  assert.deepEqual([...w.sent, ...again.view().events.map((e) => e.text), t.reason].filter((x) => /\d\.\d/.test(x)), [], "aucun nombre à l'anglaise");
});

test("une bougie d'élan rouge ferme l'achat au prix du moment, même si le bot était éteint quand elle a fini", async () => {
  for (const off of [false, true]) {
    const { c, at } = turning(), { w, bot, t } = await bought(c), risk = t.riskEur;
    let last = bot;
    if (off) { await w.until(bot, at - 10 * HOUR); w.set(at + 6 * HOUR + MIN); last = await w.open(); await last.tick(); } else { await w.until(bot, at - 30 * MIN); assert.equal(bot.state.open.length, 1, "elle n'est pas finie"); await w.until(bot, at + 2 * MIN); }
    const x = last.state.closed[0]!; assert.equal(last.state.open.length, 0); assert.equal(x.why, "bougie inverse"); assert.equal(x.closedAt, w.now - (off ? 0 : MIN)); near(x.legs[0]!.exit!, c.find((b) => b.t <= w.now && b.t + HOUR > w.now)!.o);
    assert.ok(x.r > -0.6 && x.r < 0, `${x.r}`); near(last.state.balance, START + x.r * risk);
  }
});

test("marché retiré d'un bot : plus aucun achat, mais un trade déjà ouvert garde son stop et sa sortie", async () => {
  const none = await bought(rising().c, "gbpusd"); assert.deepEqual([none.bot.state.open.length, none.bot.state.refusals.length, none.bot.view().lanes.length], [0, 0, 0], "le bot 4 h ne regarde plus le forex");
  // Trade ouvert par la version d'avant : on le pose dans le compte, comme s'il venait de son fichier.
  const { c, at } = turning(), { w, bot } = await bought(c, "gbpusd"), petrol = await bought(c), t: Sized = { ...petrol.t, id: "avant", market: "gbpusd" };
  bot.state.open.push(t); const lane = () => bot.view().lanes.find((x) => x.market === "gbpusd");
  assert.deepEqual([lane()?.bot, lane()?.trade], ["4h", "avant"], "la page le montre encore");
  await w.until(bot, at - 30 * MIN); assert.equal(bot.state.open.length, 1);
  await w.until(bot, at + 2 * MIN); assert.deepEqual([bot.state.open.length, bot.state.closed[0]!.why], [0, "bougie inverse"]); assert.equal(lane(), undefined, "fini : il n'est plus suivi");
  const seen = await bot.candles("gbpusd", "avant"); assert.ok(seen.bot && seen.bot.sign.includes(1) && seen.bot.sign.includes(-1), "on peut le revoir avec ses bougies d'élan");
});

test("bot 1 h : vend dans une tendance à la baisse, puis se retourne quand tout change de sens", async () => {
  const k = maker(3000); k.calm(CALM, -0.001); k.jump(-2.9); k.calm(6 * 24, 0); k.jump(3.2); const turn = k.end(); k.calm(9, 0);
  const w = world(); w.charts.set("or", k.c); w.set(SIGNAL - 30 * MIN);
  const bot = await w.open(); await w.until(bot, SIGNAL + 2 * MIN);
  assert.deepEqual(bot.state.open.map((t) => [t.method, t.dir]), [["1h", -1]], "le bot 4 h ne parie jamais sur une baisse");
  await w.until(bot, turn + 2 * MIN);
  assert.equal(bot.state.closed[0]!.why, "bougie inverse"); assert.ok(bot.state.open.some((t) => t.method === "1h" && t.dir === 1 && t.openedAt === turn + MIN));
});

test("les deux bots peuvent être sur le même marché, chacun avec sa mise et son stop", async () => {
  const { bot } = await bought(rising(60, 3000).c, "or"), [a, b] = bot.state.open as [Sized, Sized];
  assert.deepEqual(bot.state.open.map((t) => t.method), ["4h", "1h"]); assert.ok(b.entry - b.stop > 1.8 * (a.entry - a.stop)); near(a.riskEur + b.riskEur, 20, 0.01); assert.notEqual(a.id, b.id);
});

test("bougie finie juste avant une fermeture : elle est regardée à la réouverture, jamais au prix de fermeture", async () => {
  const back = SIGNAL + 48 * HOUR, c = rising().c.map((b) => (b.t < SIGNAL ? b : { ...b, t: b.t + 48 * HOUR }));
  // Dernier prix du vendredi : juste avant l'heure ronde, pile à l'heure, ou 5 minutes après avec un bot allumé le lendemain.
  for (const [last, start] of [[-1, -30 * MIN], [0, -30 * MIN], [5 * MIN, 10 * HOUR]] as const) {
    const w = world(), get = w.deps.fetch; w.charts.set("petrole", c); w.set(SIGNAL + start);
    w.deps.fetch = async (...x) => { const r = await get(...x); return r.at === w.now ? r : { ...r, at: SIGNAL + last }; };
    const bot = await w.open(); await bot.tick(); await w.until(bot, SIGNAL + 30 * HOUR); assert.equal(bot.state.open.length, 0, `marché fermé, dernier prix à ${last} ms`);
    for (const m of [1, 5, 12]) { w.set(back + m * MIN); await bot.tick(); }
    const at = bot.state.open[0]?.openedAt ?? 0; assert.ok(at > back && at <= back + 12 * MIN, `ouvert à ${new Date(at).toISOString()}`); assert.equal(bot.state.refusals.length, 0);
  }
});

test("dernière heure en retard : le bot l'attend, 10 minutes au plus", async () => {
  for (const late of [4, 60]) {
    const { c } = rising(), w = world(), get = w.deps.fetch; w.charts.set("petrole", c); w.set(SIGNAL - 30 * MIN);
    // Le prix avance déjà, mais l'heure qui vient de finir manque encore dans la réponse.
    w.deps.fetch = async (m, i, r) => { const x = await get(m, i, r), end = Math.floor(w.now / HOUR) * HOUR; return i === "1h" && w.now - end < late * MIN ? { ...x, candles: x.candles.filter((b) => b.t + HOUR < end) } : x; };
    const bot = await w.open(); await bot.tick();
    for (let m = 1; m <= 12; m++) { w.set(SIGNAL + m * MIN); await bot.tick(); if (m < 4) assert.equal(bot.state.open.length, 0, "la bougie est incomplète"); }
    if (late === 4) assert.equal(bot.state.open[0]!.openedAt, SIGNAL + 4 * MIN); else assert.equal(bot.state.open.length, 0, "sans cette heure, ce n'est pas une bougie d'élan");
    assert.equal(bot.state.seen["4h petrole"], late === 4 ? SIGNAL - 4 * HOUR : SIGNAL - 4 * HOUR);
  }
});

test("bot rallumé : un signal encore d'actualité est pris, un signal dépassé est noté manqué, et rien n'est noté au premier lancement", async () => {
  for (const [first, off, open, refused] of [[false, 3, 1, 0], [false, 10, 0, 1], [true, 10, 0, 0], [true, 3, 1, 0]] as const) {
    const w = world(); w.charts.set("petrole", rising().c);
    if (!first) { w.set(SIGNAL - 30 * MIN); await (await w.open()).tick(); }
    w.set(SIGNAL + off * HOUR + MIN); const bot = await w.open(); await bot.tick();
    assert.deepEqual([bot.state.open.length, bot.state.refusals.length], [open, refused], `éteint ${off} h, premier lancement : ${first}`); if (refused) { assert.match(bot.state.refusals[0]!.why, /manqué.*éteint/); assert.equal(bot.state.refusals[0]!.at, SIGNAL, "l'heure du signal, pas celle du redémarrage"); }
  }
});

test("pas d'entrée en pause, après la perte du jour, ou si le bot a raté son examen. Les sorties, elles, continuent", async () => {
  for (const [mode, why] of [["pause", /en pause/], ["perte", /limite de perte/], ["examen", new RegExp(FAILED)]] as const) {
    const w = world(); w.charts.set("petrole", rising().c); w.set(SIGNAL - 30 * MIN); const bot = await w.open(); await bot.tick();
    if (mode === "pause") bot.setPaused(true); if (mode === "perte") bot.state.day.start = START * 1.0308; if (mode === "examen") bot.state.exam!.bots.find((b) => b.bot === "4h")!.ok = false;
    await w.until(bot, SIGNAL + 2 * MIN); assert.equal(bot.state.open.length, 0, mode); assert.equal(bot.state.refusals.length, 1, mode); assert.match(bot.state.refusals[0]!.why, why);
  }
  const { c, at } = turning(), { w, bot } = await bought(c); bot.setPaused(true); bot.state.exam!.bots[0]!.ok = false;
  await w.until(bot, at + 2 * MIN); assert.equal(bot.state.closed[0]!.why, "bougie inverse");
});

test("jamais plus de 3 % du compte en jeu, et un marché en panne n'arrête pas les autres", async () => {
  const w = world(); for (const id of ["argent", "petrole", "sp500", "nasdaq"]) w.charts.set(id, rising().c); w.set(SIGNAL - 30 * MIN);
  const bot = await w.open(); await bot.tick();
  bot.state.open.push({ ...openTrade(sig({ holdHours: 999 }), marketOf("usdjpy"), 1000, w.now), riskEur: 285 }); await w.until(bot, SIGNAL + 2 * MIN);
  const own = bot.state.open.slice(1).map((t) => t.riskEur), all = 285 + own.reduce((a, x) => a + x, 0);
  assert.equal(own.length, 2); near(own[0]!, 10, 0.05); assert.ok(own[1]! < 5, "la mise est réduite à ce qui reste"); assert.ok(all <= 0.03 * START && all > 0.0297 * START, `${all} € en jeu`); assert.equal(bot.state.refusals.length, 2); assert.ok(bot.state.refusals.every((r) => /3 % du compte en jeu/.test(r.why)));
  assert.equal(bot.view().markets.filter((m) => m.problem).length, MARKETS.length - 4);
});

test("un gain en cours qui repart n'arrête pas le bot : seules l'argent encaissé et les pertes en cours comptent", async () => {
  const k = rising(0); k.calm(40, 0.25); k.calm(40, -0.2); const { w, bot, t } = await bought(k.c); t.riskEur = 400;
  await w.until(bot, SIGNAL + 41 * HOUR); const top = bot.equity(); assert.ok(top > START * 1.15, `${top}`); assert.ok(bot.view().today > 1000);
  await w.until(bot, SIGNAL + 78 * HOUR); assert.ok(bot.equity() < top * 0.88, `${bot.equity()}`); assert.ok(bot.view().today < 0, "la journée affichée suit la vraie valeur");
  assert.ok(!bot.state.stopped && !bot.state.day.halted && !bot.state.week.halted); near(bot.state.peak, START);
});

test("« Tout fermer » pendant un passage du bot ne compte pas un trade deux fois", async () => {
  const { bot } = await bought(); await Promise.all([bot.tick(), bot.closeAll()]);
  assert.equal(bot.state.closed.length, 1); assert.equal(bot.state.open.length, 0); assert.ok(bot.state.paused);
});

test("ancien compte : l'argent, l'historique et les vrais trades restent, le reste disparaît, une seule fois", async () => {
  const w = world(); w.charts.set("petrole", rising().c); w.set(SIGNAL - 30 * MIN);
  const trade = (at: number, riskEur: number, x = {}) => ({ ...openTrade(sig({ stopDist: 1.5 }), marketOf("petrole"), 100, at), id: `petrole-${at}-tendance`, regime: "hausse", riskEur, ...x });
  const old = { version: 1, ...newAccount(10_250, w.now), peak: 10_400, paused: false, studied: ["or"], hello: "", since: T0, stops: 1, open: [trade(w.now - 5 * HOUR, 100), trade(w.now - 4 * HOUR, 0)], closed: [trade(T0, 100, { r: 1.5, closedAt: T0 + HOUR, why: "objectif" }), trade(T0, 0, { r: -1, closedAt: T0 + HOUR, why: "stop" })], models: [{}], learnedAt: 5, done: { or: 1 }, refusals: [{ at: 1, market: "or", method: "elan", dir: 1, why: "x" }], lessons: [{}] };
  writeFileSync(w.path, JSON.stringify(old));
  const bot = await w.open(), s = bot.state;
  assert.deepEqual([s.balance, s.open.length, s.closed.length, s.stops, s.since, s.refusals.length], [10_250, 1, 1, 0, w.now, 0]); for (const k of ["models", "learnedAt", "done", "lessons", "studied"]) assert.ok(!(k in s), k);
  assert.equal(w.sent.filter((x) => /Nouvelles règles/.test(x)).length, 1); assert.deepEqual([bot.view().closedCount, bot.view().proof.closed], [1, 0]); assert.equal(bot.view().open[0]!.methodName, "Suivre la tendance");
  // L'ancien trade finit avec son propre objectif, pendant que le nouveau bot travaille.
  await w.until(bot, SIGNAL + HOUR + 2 * MIN); assert.equal(s.closed[1]!.why, "objectif"); near(s.balance, 10_250 + s.closed[1]!.r * 100); assert.deepEqual(s.open.map((t) => t.method), ["4h"]);
  const { proof } = bot.view(); assert.deepEqual([proof.closed, proof.gain, proof.losses], [0, 0, 0], "un gain des anciennes règles ne prouve rien pour les nouvelles");
  const again = await w.open(); assert.equal(again.state.since, s.since); assert.equal(w.sent.filter((x) => /Nouvelles règles/.test(x)).length, 1);
});

test("la page refuse les autres sites", async () => {
  const w = world(); w.charts.set("or", walk(600)); w.set(T0 + 600 * HOUR);
  const bot = await w.open(), code = accessCode(join(mkdtempSync(join(tmpdir(), "code-")), "code.txt")), server = serveTrading(0, bot, () => {}, code);
  await new Promise((r) => server.once("listening", r));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`, cookie = `bot_trading=${code}`, post = (h: Record<string, string>, path = "pause") => fetch(`${url}/${path}`, { method: "POST", headers: h });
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
    w.set(w.now + MIN); assert.equal((await post({ origin: url, "x-bot": "1", cookie }, "exam")).status, 200); assert.equal(bot.state.exam!.at, w.now);
    assert.equal((await (await fetch(`${url}/candles?market=or`, { headers: { cookie } })).json()).candles.length, 600);
    assert.equal((await (await fetch(`${url}/candles?market=or&trade=inconnu`, { headers: { cookie } })).json()).candles.length, 0);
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
  const a = newAccount(10_000, T0), t = openTrade(sig(), or, 1000, T0), why = (x = a, eq = 10_000, open: Sized[] = [], tr = t, l = LIMITS) => { const v = allow(x, eq, open, tr, or, l); return "why" in v ? v.why : v.risk; };
  assert.equal(why(), 100); assert.equal(why(a, 10_000, [], t, ELAN_LIMITS), 10);
  for (const bad of [{ ...t, entry: NaN }, { ...t, stop: 0 }, { ...t, legs: [] }]) assert.equal(why(a, 10_000, [], bad), "ordre invalide");
  assert.match(String(why(a, 10_000, [], { ...t, stop: 1010 })), /mauvais côté/);
  assert.match(String(why(a, 10_000, [sized()])), /déjà ouvert/); assert.equal(why(a, 10_000, [sized({ method: "1h" })]), 100, "un autre bot sur le même marché ne gêne pas");
  const others = ["argent", "petrole", "eurusd"].map((market) => sized({ market }));
  assert.equal(why(a, 10_000, others.slice(0, 2)), 100); assert.match(String(why(a, 10_000, others)), /en jeu/);
  // Déjà −2,5 % aujourd'hui : la mise se réduit pour ne pas casser la limite de 3 %, puis le trade est refusé.
  near(Number(why({ ...a, balance: 9750 }, 9750)), 50); assert.match(String(why({ ...a, balance: 9710 }, 9710)), /dépasser une limite/);
  assert.match(String(why({ ...a, stopped: true })), /arrêt complet/);
  assert.match(String(why({ ...a, week: { ...a.week, halted: true } })), /semaine/);
});

test("arrêt complet : tout est fermé, et seul l'utilisateur peut reprendre", async () => {
  const { w, bot } = await bought(); assert.equal(bot.state.open.length, 1);
  bot.state.peak = START * 1.2; await bot.tick();
  assert.equal(bot.state.open.length, 0); assert.ok(bot.state.stopped && bot.state.paused); assert.ok(w.sent.some((x) => x.includes("Arrêt complet")));
  assert.ok(new TradingBot(w.deps).state.stopped, "toujours arrêté après un redémarrage");
  bot.setPaused(false); assert.equal(bot.state.stopped, false); near(bot.state.peak, bot.equity());
});

test("prix aberrant : bougie isolée retirée, vrai mouvement gardé, prix refusé puis accepté s'il dure", async () => {
  const c = [bar(0, 100, 101, 99, 100), bar(1, 100, 900, 99, 100), bar(2, 100, 101, 99, 100), bar(3, 150, 151, 149, 150), bar(4, 150, 151, 149, 150), bar(5, 900, 900, 900, 900)];
  assert.deepEqual(despike(c, 30).map((b) => (b.t - T0) / HOUR), [0, 2, 3, 4]);
  const w = world(), d = w.deps, get = d.fetch; let bad = 0;
  w.charts.set("or", walk(600, 5, 3000)); w.set(T0 + 590 * HOUR);
  d.fetch = async (...x) => { const r = await get(...x); return bad ? { ...r, price: bad } : r; };
  const bot = await w.open();
  const seen = () => bot.view().markets.find((m) => m.id === "or")!, before = seen().price; bad = 99_999;
  w.set(w.now + HOUR + 60_000); await bot.tick();
  assert.equal(seen().price, before); assert.match(seen().problem!, /aberrant/);
  w.set(w.now + 11 * 60_000); await bot.tick();
  assert.equal(seen().price, 99_999);
});

test("un marché en panne au premier lancement passe l'examen dès son retour", async () => {
  const w = world(); w.charts.set("or", walk(1900, 5, 3000)); w.set(T0 + 1500 * HOUR);
  const bot = new TradingBot(w.deps); assert.throws(() => bot.examine(), /pas encore chargés/); assert.equal(bot.state.exam, null);
  await bot.start(); const rows = () => bot.state.exam!.rows.map((x) => `${x.bot} ${x.market}`);
  assert.deepEqual(rows(), ["4h or", "1h or"]); const first = bot.state.exam!.at;
  for (let k = 0; k < 16; k++) { w.set(w.now + 60_000); await bot.tick(); }
  assert.ok(w.sent.some((x) => x.includes("Prix absents"))); assert.equal(bot.state.exam!.at, first);
  w.charts.set("btc", walk(1900, 6)); w.set(w.now + 11 * 60_000); await bot.tick();
  assert.deepEqual(rows(), ["4h or", "4h btc", "1h or", "1h btc"]); assert.ok(w.sent.some((x) => x.includes("Prix revenus")));
  const second = bot.state.exam!.at; await w.until(bot, w.now + 3 * DAY); assert.equal(bot.state.exam!.at, second); await w.until(bot, w.now + 5 * DAY); assert.ok(bot.state.exam!.at >= second + 7 * DAY, "refait chaque semaine");
  // Un marché que les règles ont retiré ne doit plus compter dans la note du bot.
  const third = bot.state.exam!.at; bot.state.exam!.rows.push({ ...bot.state.exam!.rows[0]!, market: "gbpusd" }); await w.until(bot, w.now + HOUR + 2 * MIN);
  assert.ok(bot.state.exam!.at > third); assert.deepEqual(rows(), ["4h or", "4h btc", "1h or", "1h btc"]);
});

test("fichier abîmé : la dernière sauvegarde est reprise, en pause", async () => {
  const w = world(); w.set(Date.now());
  const bot = new TradingBot(w.deps); bot.state.balance = 9876; bot.setPaused(false); bot.setPaused(false);
  writeFileSync(w.path, '{"version":1,"bal');
  const again = new TradingBot(w.deps);
  assert.equal(again.state.balance, 9876); assert.ok(again.state.paused); assert.ok(existsSync(`${w.path}.abime`)); assert.equal(w.sent.length, 1);
  writeFileSync(w.path, "x"); writeFileSync(`${w.path}.sauvegarde1`, "x");
  assert.throws(() => new TradingBot(w.deps), /illisibles/);
});

test("un trade annoncé est déjà enregistré, et 5 pannes de suite préviennent une seule fois", async () => {
  const w = world(); w.charts.set("petrole", rising().c); w.set(SIGNAL - 30 * MIN);
  let saved = -1; const send = w.deps.notify; w.deps.notify = (t) => { send(t); if (t.startsWith("📈")) saved = JSON.parse(readFileSync(w.path, "utf8")).open.length; };
  const bot = await w.open(); await w.until(bot, SIGNAL + 2 * MIN); assert.equal(saved, 1);
  for (let k = 0; k < 9; k++) bot.failed(new Error("panne"));
  assert.equal(w.sent.filter((x) => x.startsWith("🚨")).length, 1);
});

test("prix en direct : la bougie en cours s'affiche, mais ne sert jamais à décider", async () => {
  const w = world(), end = T0 + 600 * HOUR; w.set(end + 5 * 60_000);
  const min = (k: number, p: number): Candle => ({ t: end + k * 60_000, o: p, h: p + 2, l: p - 2, c: p + 1, v: 1 });
  w.charts.set("or", walk(601, 5, 3000)); w.minute.set("or", [min(0, 3000), min(1, 3010), min(2, 2990)]);
  const bot = await w.open();
  const h = await bot.liveCandles("or", "1h"), last = h.candles.at(-1)!;
  assert.deepEqual([last.t, last.o, last.h, last.l, last.c], [end, 3000, 3012, 2988, 2991]); assert.ok(h.live);
  assert.equal(bot.book.get("or")!.c.at(-1)!.t, end - HOUR);
  assert.equal((await bot.liveCandles("or", "1m")).candles.length, 3);
  await assert.rejects(bot.liveCandles("xxx", "1h"), /inconnu/);
  assert.deepEqual(group([bar(0, 1, 5, 1, 2), bar(1, 2, 9, 0, 3), bar(4, 3, 3, 3, 3)], 4 * HOUR).map((b) => [b.o, b.h, b.l, b.c, b.v]), [[1, 9, 0, 3, 2], [3, 3, 3, 3, 1]]);
});

test("textes : nombres à la française, sans « −0 »", () => {
  assert.deepEqual([num(3591.6, 1), num(1.06712, 5), num(-1234567.891), num(-0.001), num(999.6, 0), num(1000, 0)], ["3\u00a0591,6", "1,06712", "−1\u00a0234\u00a0567,89", "0,00", "1\u00a0000", "1\u00a0000"]);
  assert.deepEqual([eur(-1234.5), eur(12), eur(-0.001)], ["−1\u00a0234,50 €", "+12,00 €", "0,00 €"]);
});

test("graphique du bot : ligne des 20 bougies, tendance et bougies d'élan, alignées sur les bougies", async () => {
  const { w, bot, t } = await bought(), entry = k4(SIGNAL), x = await bot.liveCandles("petrole", "4h"), b = x.bot!, i = x.candles.findIndex((c) => c.t === entry);
  for (const l of [b.high, b.low, b.trend, b.sign, b.miss]) assert.equal(l.length, x.candles.length);
  assert.equal(b.miss[i], "", "rien ne manque : cette bougie ouvre un trade"); assert.ok(b.miss.every((m, k) => (m === null) === (b.sign[k] === 0)));
  assert.equal(b.sign[i], 1); near(b.high[i]!, Math.max(...x.candles.slice(i - 20, i).map((c) => c.h))); near(b.low[i]!, Math.min(...x.candles.slice(i - 20, i).map((c) => c.l))); assert.ok(b.trend[i]! < x.candles[i]!.c); assert.equal(b.high[0], null); assert.equal(b.trend[100], null);
  assert.equal(b.both, false, "ce bot ne vend jamais"); assert.equal((await bot.liveCandles("petrole", "1h")).bot, undefined, "le bot 1 h ne suit pas le pétrole");
  // Revoir le trade : des bougies de 4 h, avec la bougie du signal et la suite.
  await w.until(bot, SIGNAL + 9 * HOUR); const r = await bot.candles("petrole", t.id), at = r.candles.findIndex((c) => c.t === entry); assert.equal(r.bot!.sign[at], 1); assert.equal(at, 59); assert.ok(r.candles.length > at + 2); assert.deepEqual((await bot.candles("petrole", "inconnu")).candles, []);
  bot.state.closed.push({ ...t, id: "vieux", openedAt: T0 - 9 * DAY, closedAt: T0 - 8 * DAY }); assert.deepEqual((await bot.candles("petrole", "vieux")).candles, [], "plus vieux que les prix connus");
});
const k4 = (end: number) => end - 4 * HOUR;

test("où en est chaque bot sur chaque marché : prix à dépasser, taille voulue, tendance et dernière bougie d'élan", async () => {
  const { w, bot, t } = await bought(turning().c), lane = (bot4: string, market = "petrole") => bot.view().lanes.find((x) => x.bot === bot4 && x.market === market), c = w.charts.get("petrole")!;
  const four = lane("4h")!, last20 = group(c.slice(0, CALM + 4), 4 * HOUR).slice(-20);
  near(four.buy!, Math.max(...last20.map((b) => b.h))); assert.equal(four.sell, null, "ce bot ne vend jamais"); assert.ok(four.need! > 2 && four.need! < 2.6); assert.deepEqual([four.trend, four.trade, four.next], [1, t.id, SIGNAL + 4 * HOUR]);
  assert.deepEqual(four.last, { at: SIGNAL, dir: 1, missing: [] }); assert.equal(four.exam!.n, 0);
  assert.equal(lane("1h"), undefined); assert.equal(bot.view().lanes.length, 1, "les marchés sans prix n'ont pas de ligne");
  await w.until(bot, turning().at + 2 * MIN); const red = lane("4h")!; assert.equal(red.last!.dir, -1); assert.match(red.last!.missing.join(), /baisse/); assert.equal(red.trade, null);
});

test("prix à dépasser : le plus haut des 20 bougies, ou la moyenne de tendance si elle est plus haut. Rien sans recul suffisant", async () => {
  const w = world(), k = maker(3000), hour = RULES[1] as Rules; k.calm(CALM + 9, -0.001); w.charts.set("or", k.c); w.charts.set("btc", walk(601, 5).map((b) => ({ ...b, t: b.t - T0 + SIGNAL - 601 * HOUR }))); w.set(SIGNAL + MIN);
  const bot = await w.open(), lane = (id: string, market: string) => bot.view().lanes.find((x) => x.bot === id && x.market === market)!, v = wave(hour, prepare(k.c), "matières", SIGNAL), n = v.c.length, last20 = v.c.slice(-20);
  assert.ok(v.trend[n - 1]! > Math.max(...last20.map((b) => b.h)), "marché qui baisse : sa moyenne est au-dessus"); near(lane("1h", "or").buy!, v.trend[n - 1]!); near(lane("1h", "or").sell!, Math.min(...last20.map((b) => b.l))); assert.equal(lane("1h", "or").trend, -1);
  assert.deepEqual([lane("4h", "btc").buy, lane("1h", "btc").buy, lane("1h", "btc").sell, lane("1h", "btc").trend], [null, null, null, 0]);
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
  for (let value = 10_000; value > 8_900; value -= 0.5) for (const l of [LIMITS, ELAN_LIMITS]) {
    // Nouveau jour, nouvelle semaine : seule la baisse depuis le plus haut compte encore.
    const a = { ...newAccount(value, T0), peak: 10_000 }, stopped = trips(a, value, l).includes("arrêt complet"), v = allow(a, value, [], t, or, l);
    assert.equal("risk" in v, !stopped, `compte ${value}, mise ${l.riskPct} % : ${JSON.stringify(v)}`);
    if ("risk" in v) assert.ok(value - v.risk >= 9000 - 1e-6 && v.risk > 0);
    if (value <= 9000) assert.ok(stopped);
    if (value >= 9050) assert.ok(!stopped);
  }
});

test("la minute perdue au changement de journée est relue", async () => {
  const { w, bot, t } = await bought(), asked: string[] = [], m0 = SIGNAL + MIN, get = w.deps.fetch, hit: Candle = { t: m0 + MIN, o: t.entry, h: t.entry, l: t.stop, c: t.entry, v: 0 }, after: Candle = { ...hit, t: m0 + 4 * MIN, l: t.entry };
  // La lecture courte ne commence qu'après la minute où le stop a été touché.
  w.deps.fetch = async (m, interval, range) => { if (interval !== "1m" || m.id !== "petrole") return get(m, interval, range); asked.push(range); return { candles: range === "1d" ? [after] : [hit, after], price: t.entry, at: w.now }; };
  w.set(m0 + 5 * MIN); await bot.tick();
  assert.ok(asked.includes("5d")); assert.equal(bot.state.open.length, 0); assert.equal(bot.state.closed[0]!.why, "stop");
});

test("bougies d'une minute absentes alors que le prix avance : les heures terminées font jouer le stop", async () => {
  const k = rising(1); k.go(-2.2, 0, 0); k.calm(5, 0.3); const { w, bot } = await bought(k.c);
  await w.until(bot, SIGNAL + 3 * HOUR + 2 * MIN); const done = bot.state.closed[0]!; assert.deepEqual([done.why, done.closedAt], ["stop", SIGNAL + 2 * HOUR]);
});

test("un arrêt brutal est reconnu au démarrage suivant, un arrêt normal non", () => {
  const path = join(mkdtempSync(join(tmpdir(), "marche-")), "en-marche");
  assert.equal(markRunning(path).crashed, false);
  const again = markRunning(path); assert.equal(again.crashed, true);
  again.clean(); assert.equal(markRunning(path).crashed, false);
});

/** Prix au hasard avec des accélérations, pour que les deux bots trouvent souvent des bougies d'élan. */
function lively(n: number, seed: number, start: number) {
  let x = seed, p = start, push = 0; const rnd = () => (x = (x * 16807) % 2147483647) / 2147483647;
  return Array.from({ length: n }, (_, i): Candle => { if (i % 30 === 0) push = (rnd() - 0.45) * 0.03; const o = p; p *= 1 + (rnd() - 0.5) * 0.006 + (i % 30 < 3 ? push : 0); return { t: T0 + i * HOUR, o, h: Math.max(o, p) * (1 + rnd() * 0.001), l: Math.min(o, p) * (1 - rnd() * 0.001), c: p, v: i % 30 < 3 ? 300 : 80 + rnd() * 40 }; });
}
test("le bot en direct et le test sur le passé prennent exactement les mêmes trades", async () => {
  const c = lively(1600 + 2600, 77, 3000), index = new Map(c.map((b, i) => [b.t, i])), w = world(), from = c[1600]!.t;
  // Chaque heure est rejouée en direct : son ouverture, ses deux extrêmes, puis sa fermeture.
  w.deps.fetch = async (m, interval): Promise<Chart> => {
    if (m.id !== "or") throw new Error("en panne");
    const i = index.get(Math.floor(w.now / HOUR) * HOUR)!, price = c[i]!.o;
    if (interval === "1h") return { candles: c.slice(0, i), price, at: w.now };
    const go = (t: number, a: number, b: number): Candle => ({ t, o: a, h: Math.max(a, b), l: Math.min(a, b), c: b, v: 0 });
    return { price, at: w.now, candles: c.slice(i - 30, i).flatMap((b) => { const [x, y] = b.c > b.o ? [b.l, b.h] : [b.h, b.l]; return [go(b.t + 2 * MIN, b.o, x), go(b.t + 20 * MIN, x, y), go(b.t + 40 * MIN, y, b.c)]; }) };
  };
  w.set(from + MIN); const bot = await w.open(); await bot.tick(); await w.until(bot, c.at(-1)!.t + 2 * MIN);
  const r = runPortfolio(new Map([["or", prepare(c.slice(0, -1))]]), { start: START, from }), name = (t: Sized) => [t.method, t.dir, new Date(t.openedAt).toISOString().slice(0, 13), t.why].join(" ");
  const live = bot.state.closed; assert.ok(live.length > 12, `${live.length} trades en direct, ${r.done.length} sur le passé`); assert.ok(new Set(live.map((t) => t.why)).size === 2 && new Set(live.map((t) => t.method)).size === 2);
  assert.deepEqual(live.map(name).sort(), r.done.map(name).sort());
  for (const t of live) { const y = r.done.find((x) => name(x) === name(t))!; near(t.r, y.r, 0.002); near(t.riskEur, y.riskEur, 0.02); }
  near(bot.equity(), r.end, 0.2);
});

test("prix groupés : un marché absent ou aberrant est relu seul, une panne revient à la lecture un par un", async () => {
  const raw = { spark: { result: [{ symbol: "GC=F", response: [{ meta: { regularMarketPrice: 3000, regularMarketTime: 100 } }] }, { symbol: "??", response: [{ meta: { regularMarketPrice: 1, regularMarketTime: 100 } }] }, { symbol: "SI=F", response: [{ meta: {} }] }] } };
  assert.deepEqual([...parseQuotes(raw)], [["or", { price: 3000, at: 100_000 }]]); assert.throws(() => parseQuotes({}), /aucun prix/);
  const w = world(), c = walk(600, 5, 3000), asked: string[] = []; w.charts.set("or", c); w.charts.set("argent", c); w.set(c[500]!.t + 30 * 60_000);
  const one = w.deps.fetch; w.deps.fetch = (m, i, r) => { asked.push(m.id); return one(m, i, r); };
  let answer: () => Map<string, { price: number; at: number }> = () => new Map([["or", { price: 3001, at: w.now }], ["argent", { price: 9, at: w.now }]]);
  w.deps.quotes = async () => answer();
  const bot = await w.open(), price = (id: string) => bot.view().markets.find((m) => m.id === id)!.price;
  asked.length = 0; w.set(w.now + 60_000); await bot.tick();
  assert.equal(price("or"), 3001); assert.ok(!asked.includes("or"), "déjà reçu avec les autres"); assert.ok(asked.includes("argent"), "prix aberrant : relu seul"); assert.notEqual(price("argent"), 9);
  answer = () => { throw new Error("panne"); }; asked.length = 0; w.set(w.now + 60_000); await bot.tick();
  assert.ok(asked.includes("or") && asked.includes("argent"));
});

test("marché fermé : relu toutes les 10 minutes, sans rater le stop", async () => {
  const { w, bot, t } = await bought(rising(1).c), one = w.deps.fetch, m0 = SIGNAL + 5 * HOUR; let reads = 0;
  w.deps.quotes = async () => new Map([["petrole", { price: t.entry, at: SIGNAL + MIN }]]); w.deps.fetch = (m, k, r) => { if (m.id === "petrole" && k !== "1h") reads++; return one(m, k, r); };
  w.minute.set("petrole", [{ t: SIGNAL + 3 * MIN, o: t.entry, h: t.entry, l: t.stop, c: t.entry, v: 0 }]);
  t.seen = SIGNAL + 4 * MIN; for (let k = 1; k <= 12; k++) { w.set(m0 + k * MIN); await bot.tick(); } assert.ok(reads >= 1 && reads <= 3, `${reads} lectures`); assert.equal(bot.state.open.length, 1);
  t.seen = SIGNAL + 2 * MIN; for (let k = 13; k <= 24; k++) { w.set(m0 + k * MIN); await bot.tick(); } assert.equal(bot.state.closed[0]?.why, "stop");
});

test("le test sur le passé se fait tout seul, reste affiché après un redémarrage, et un ancien format est ignoré", async () => {
  const w = world(); w.charts.set("or", walk(5000, 31, 3000, 0.006)); w.set(T0 + 4900 * HOUR);
  const bot = await w.open(); await bot.tick(); assert.equal(bot.report, null, "les stops n'attendent pas ce calcul"); assert.equal(bot.view().tested, null); await bot.renew(); assert.equal(bot.view().tested, w.now, "la page sait qu'un nouveau résultat l'attend");
  assert.equal(bot.report!.at, w.now); assert.ok(bot.report!.figures.length === 2 && bot.report!.starts.length >= 1); assert.deepEqual(new TradingBot(w.deps).report, bot.report);
  const at = bot.report!.at; await w.until(bot, w.now + 2 * HOUR); await bot.renew(); assert.equal(bot.report!.at, at, "refait seulement après un nouvel examen"); bot.examine(); await bot.renew(); assert.equal(bot.report!.at, w.now);
  const file = join(w.path, "..", "backtest.json"); writeFileSync(file, JSON.stringify({ version: 3, report: {} })); assert.equal(new TradingBot(w.deps).report, null);
  writeFileSync(file, "abîmé"); assert.equal(new TradingBot(w.deps).report, null);
});

test("une panne passagère d'un graphique ne crie pas au loup, une panne qui dure est signalée", async () => {
  const w = world(), { c } = rising(); w.charts.set("petrole", c); w.set(SIGNAL - 40 * MIN);
  w.deps.quotes = async () => new Map([["petrole", { price: c.find((b) => b.t + HOUR > w.now)!.o, at: w.now }]]);
  const bot = await w.open(), one = w.deps.fetch, oil = () => bot.view().markets.find((m) => m.id === "petrole")!, minutes = async (n: number) => { for (let k = 0; k < n; k++) { w.set(w.now + MIN); await bot.tick(); } };
  w.deps.fetch = async () => { throw new Error("en panne"); }; await bot.liveCandles("petrole", "5m"); assert.equal(oil().problem, "en panne");
  w.deps.fetch = one; await minutes(18);
  assert.equal(oil().problem, null); assert.ok(!w.sent.some((t) => /absents.*Pétrole/.test(t)));
  // Le trade ouvert n'est plus suivi : les prix groupés arrivent, mais le stop n'est plus surveillé.
  w.set(SIGNAL + MIN); await bot.tick(); assert.equal(bot.state.open.length, 1);
  w.deps.fetch = async (m, k, r) => { if (m.id === "petrole") throw new Error("en panne"); return one(m, k, r); }; await minutes(18);
  assert.equal(w.sent.filter((t) => /absents.*Pétrole/.test(t)).length, 1);
  w.deps.fetch = one; await minutes(2); assert.ok(w.sent.some((t) => /revenus.*Pétrole/.test(t)));
});
