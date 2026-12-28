import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { START, TradingBot, type BotDeps } from "../src/trading/bot.ts";
import { daily, DAY, HOUR, MARKETS, type Candle, type Chart } from "../src/trading/data.ts";
import { LIMITS } from "../src/trading/risk.ts";
import { SLOW_MARKETS, SLOW_PARAMS, SLOW_START } from "../src/trading/slow.ts";
import { exposure } from "../src/trading/trade.ts";
import { serveTrading } from "../src/trading/web.ts";

const MIN = 60_000, near = (a: number, b: number, e = 1e-6) => assert.ok(Math.abs(a - b) < e, `${a} ≠ ${b}`);
/** Première journée : elle commence un mardi à 22 h UTC, donc c'est celle du mercredi 1er janvier 2025. */
const D0 = Date.UTC(2025, 0, 1) - 2 * HOUR;
type Day = [o: number, h: number, l: number, c: number];
/** Des journées en bougies d'une heure : ouverture, plus bas à 8 h, plus haut à 16 h, puis clôture. */
const hours = (days: Day[], from = D0): Candle[] => days.flatMap(([o, h, l, c], d) => Array.from({ length: 24 }, (_, k) => {
  const p = k < 8 ? o : k < 16 ? l : k < 23 ? h : c, q = k === 7 ? l : k === 15 ? h : k === 22 ? c : p;
  return { t: from + d * DAY + k * HOUR, o: p, h: Math.max(p, q), l: Math.min(p, q), c: q, v: 1 };
}));
const calm = (n: number): Day[] => Array.from({ length: n }, (_, i) => [1000, 1005, 995, i % 2 ? 1001 : 999]);
/** Une journée qui finit nettement au-dessus du plus haut d'avant, et son contraire. */
const UP: Day = [1000, 1030, 998, 1028], DOWN: Day = [1000, 1002, 970, 972], FLAT: Day = [1028, 1031, 1025, 1028];
const N = 260, SIGNAL = D0 + (N + 1) * DAY; // fin de la journée du signal

/** Faux marché : bougies d'une heure par marché, et une horloge que l'on avance. */
function world(charts: Record<string, Candle[]>, slow = true) {
  const dir = mkdtempSync(join(tmpdir(), "lent-")), sent: string[] = [], logs: string[] = []; let now = 0;
  const deps: BotDeps = { path: join(dir, "state.json"), ...(slow ? { slow: join(dir, "lent.json") } : {}), now: () => now, notify: (t) => sent.push(t), log: (t) => logs.push(t), fetch: async (m, interval): Promise<Chart> => {
    const c = charts[m.id];
    if (!c) throw new Error("en panne");
    const done = c.filter((b) => b.t + HOUR <= now), last = done.at(-1)!, b = c.find((x) => x.t <= now && x.t + HOUR > now), at = b ? now : last.t + HOUR, price = b ? b.o : last.c;
    return { candles: interval === "1h" ? done : [], price, at };
  } };
  /** Le compte rapide reste sans trade ici : ses deux bots ont « raté » leur examen. */
  const open = async () => { const b = new TradingBot(deps); await b.start(); b.state.exam!.at = Infinity; for (const x of b.state.exam!.bots) x.ok = false; return b; };
  /** Avance d'heure en heure, 2 minutes après chaque heure ronde. */
  const until = async (b: TradingBot, end: number) => { for (let t = Math.floor(now / HOUR) * HOUR + HOUR; t + 2 * MIN <= end; t += HOUR) { now = t + 2 * MIN; await b.tick(); } now = end; };
  return { deps, dir, sent, logs, open, until, set: (t: number) => { now = t; }, get now() { return now; } };
}

test("journées : finies à 22 h UTC, week-end compté avec lundi, et la suite ne change pas une journée finie", () => {
  const c = hours(calm(14)), crypto = daily(c, "crypto"), gold = daily(c, "matières");
  assert.equal(crypto.length, 14); assert.deepEqual(crypto[3], { t: D0 + 3 * DAY, o: 1000, h: 1005, l: 995, c: 1001, v: 24 });
  // Mercredi 1er janvier : les samedis et dimanches rejoignent lundi.
  assert.deepEqual(gold.map((b) => new Date(b.t + DAY).getUTCDay()), [3, 4, 5, 1, 2, 3, 4, 5, 1, 2]);
  assert.equal(gold[3]!.v, 3 * 24); assert.equal(gold[3]!.t, D0 + 5 * DAY);
  for (let n = 30; n < c.length; n += 37) for (const g of ["crypto", "matières"] as const) assert.deepEqual(daily(c.slice(0, n), g).slice(0, -1), daily(c, g).slice(0, daily(c.slice(0, n), g).length - 1));
});

test("compte lent : achète une seule fois après la fin de la journée, et jamais à la baisse", async () => {
  const w = world({ btc: hours([...calm(N), UP, FLAT, FLAT]), eth: hours([...calm(N), DOWN, [972, 975, 969, 972], [972, 975, 969, 972]]) });
  w.set(SIGNAL - 5 * HOUR);
  const bot = await w.open(), slow = bot.slow!;
  await w.until(bot, SIGNAL + 30 * MIN);
  assert.equal(slow.state.open.length, 0, "la journée n'est pas encore confirmée");
  await w.until(bot, SIGNAL + HOUR + 10 * MIN);
  assert.deepEqual(slow.state.open.map((t) => [t.market, t.dir, t.entry]), [["btc", 1, 1028]]);
  const t = slow.state.open[0]!; // ATR 14 après la journée du signal : 10 + (32 − 10) / 14
  near(t.entry - t.stop, 1.5 * (10 + 22 / 14), 0.02); near(t.legs[0]!.target! - t.entry, 1.5 * (t.entry - t.stop)); assert.equal(t.deadline! - t.openedAt, 72 * DAY);
  assert.equal(w.sent.filter((x) => /Compte lent.*achat Bitcoin/i.test(x)).length, 1);
  assert.deepEqual([...w.sent, ...slow.view().events.map((e) => e.text), t.reason].filter((x) => /\d\.\d/.test(x)), [], "aucun nombre à l'anglaise");
  await w.until(bot, SIGNAL + 20 * HOUR);
  const again = await w.open(); await w.until(again, SIGNAL + 30 * HOUR);
  assert.equal(again.slow!.state.open.length + again.slow!.state.closed.length, 1, "pas de doublon, même après un redémarrage");
});

test("ordinateur éteint : l'achat reste possible jusqu'à la fin de la journée suivante, ensuite le signal est noté manqué", async () => {
  const btc = hours([...calm(N), UP, FLAT, FLAT, FLAT]);
  for (const [off, bought] of [[10, 1], [23, 1], [27, 0], [50, 0]] as const) {
    const w = world({ btc }); w.set(SIGNAL - 30 * HOUR); await w.open(); // vu une première fois, puis éteint
    w.set(SIGNAL + off * HOUR + 40 * MIN); const bot = await w.open(); await bot.tick();
    assert.equal(bot.slow!.state.open.length, 0, "l'heure en cours n'est pas finie");
    await w.until(bot, w.now + HOUR);
    assert.equal(bot.slow!.state.open.length, bought, `${off} h`); assert.equal(bot.slow!.state.refusals.length, 1 - bought, `${off} h`);
    if (!bought) assert.match(bot.slow!.state.refusals[0]!.why, /éteint/);
  }
});

test("signal du vendredi : l'achat attend la réouverture", async () => {
  // Or : ouvert de dimanche 23 h à vendredi 22 h UTC. Le signal tombe un vendredi.
  const n = N + 84, shift = DAY + 84 * DAY, c = hours([...calm(n), UP, FLAT, FLAT, FLAT, FLAT], D0 + DAY).filter((b) => { const d = new Date(b.t + 2 * HOUR).getUTCDay(); return d >= 1 && d <= 5 && new Date(b.t).getUTCHours() !== 22; }), friday = SIGNAL + shift;
  assert.equal(new Date(friday).getUTCDay(), 5);
  const w = world({ or: c }); w.set(friday - 3 * HOUR); const bot = await w.open();
  await w.until(bot, friday + 2 * DAY + HOUR); assert.equal(bot.slow!.state.open.length, 0, "fermé");
  await w.until(bot, friday + 2 * DAY + 2 * HOUR + 10 * MIN); assert.equal(bot.slow!.state.open.length, 1);
  assert.equal(new Date(bot.slow!.state.open[0]!.openedAt).toISOString().slice(11, 16), "00:02");
});

test("sans levier : 50 % du compte investi au plus, 1 % risqué au plus, et des frais faibles", async () => {
  assert.deepEqual(SLOW_MARKETS.map((m) => m.id), MARKETS.map((m) => m.id).filter((id) => id !== "sp500"), "les 10 marchés de son essai sur 25 ans");
  assert.ok(SLOW_MARKETS.every((m) => m.leverage === 1 && m.yearlyPct === (m.id === "petrole" ? 7.5 : 0.5)));
  assert.ok(MARKETS.every((m) => m.leverage > 1 && m.yearlyPct > 0.5), "le compte rapide garde ses règles");
  const btc = hours([...calm(N), UP, FLAT, FLAT]), w = world({ btc, eth: btc, sol: btc }); w.set(SIGNAL - HOUR);
  const bot = await w.open(); await w.until(bot, SIGNAL + 2 * HOUR);
  const s = bot.slow!.state, invested = s.open.reduce((a, t) => a + t.riskEur * exposure(t), 0);
  assert.ok(invested <= SLOW_START / 2 + 1 && invested > SLOW_START * 0.45, `${invested} €`); assert.ok(s.open.every((t) => t.riskEur <= SLOW_START * LIMITS.riskPct / 100));
  assert.ok(s.refusals.some((r) => /moitié du compte/.test(r.why)));
  assert.equal(bot.state.open.length, 0); assert.equal(bot.equity(), START);
});

test("stop et objectif comptent même bot éteint, et le solde suit chaque trade", async () => {
  for (const [next, why, r] of [[[1028, 1029, 990, 1000], "stop", -1], [[1028, 1080, 1027, 1029], "objectif", 1.295]] as [Day, string, number][]) {
    const w = world({ btc: hours([...calm(N), UP, FLAT, next, [next[3], next[3] + 1, next[3] - 1, next[3]]]) }); w.set(SIGNAL - HOUR);
    const bot = await w.open(); await w.until(bot, SIGNAL + 3 * HOUR); const risk = bot.slow!.state.open[0]!.riskEur;
    w.set(SIGNAL + 2 * DAY + 5 * HOUR); const s = (await w.open()).slow!.state;
    assert.equal(s.open.length, 0); assert.equal(s.closed[0]!.why, why); near(s.closed[0]!.r, r, 0.01); near(s.balance, SLOW_START + s.closed[0]!.r * risk);
    assert.ok(w.sent.some((x) => x.includes("Compte lent") && x.startsWith(r > 0 ? "✅" : "❌")));
  }
});

test("pause, Tout fermer et arrêt complet ne touchent que leur compte", async () => {
  const w = world({ btc: hours([...calm(N), UP, FLAT, FLAT]) }); w.set(SIGNAL - HOUR);
  const bot = await w.open(), slow = bot.slow!;
  slow.setPaused(true); assert.equal(bot.state.paused, false);
  await w.until(bot, SIGNAL + 2 * HOUR); assert.equal(slow.state.open.length, 0); assert.match(slow.state.refusals[0]!.why, /pause/);
  const v = world({ btc: hours([...calm(N), UP, FLAT, FLAT]) }); v.set(SIGNAL - HOUR);
  const b = await v.open(), s = b.slow!; await v.until(b, SIGNAL + 2 * HOUR); assert.equal(s.state.open.length, 1);
  await b.closeAll(); assert.ok(b.state.paused); assert.equal(s.state.open.length, 1, "le bouton du compte rapide ne ferme pas le compte lent"); assert.equal(s.state.paused, false);
  s.closeAll(); assert.equal(s.state.open.length, 0); assert.ok(s.state.paused); assert.equal(s.state.closed[0]!.why, "fermé à la main");
  const x = world({ btc: hours([...calm(N), UP, FLAT, FLAT]) }); x.set(SIGNAL - HOUR);
  const c = await x.open(), z = c.slow!; await x.until(c, SIGNAL + 2 * HOUR); z.state.peak = SLOW_START * 1.2; await x.until(c, SIGNAL + 3 * HOUR + 5 * MIN);
  assert.ok(z.state.stopped && z.state.paused && !z.state.open.length && z.state.stops === 1); assert.ok(x.sent.some((t) => /Compte lent.*arrêt complet/i.test(t)));
  assert.ok(!c.state.stopped && !c.state.paused); z.setPaused(false); assert.ok(!z.state.stopped); near(z.state.peak, z.equity());
});

test("fichier à part : relu, repris d'une sauvegarde s'il est abîmé, et sans lui le compte rapide marche quand même", async () => {
  const w = world({ btc: hours(calm(N)) }); w.set(Date.now()); // les sauvegardes suivent l'horloge du disque
  const path = w.deps.slow!, bot = new TradingBot(w.deps); bot.slow!.state.balance = 9876; bot.slow!.setPaused(true); bot.slow!.setPaused(false);
  assert.equal(new TradingBot(w.deps).slow!.state.balance, 9876); assert.equal(bot.state.balance, START);
  writeFileSync(path, '{"version":1,"bal'); const again = new TradingBot(w.deps);
  assert.equal(again.slow!.state.balance, 9876); assert.ok(again.slow!.state.paused && !again.state.paused); assert.ok(existsSync(`${path}.abime`)); assert.ok(w.sent.some((x) => /compte lent.*abîmé/i.test(x)));
  writeFileSync(path, "x"); writeFileSync(`${path}.sauvegarde1`, "x"); const last = new TradingBot(w.deps);
  const v = last.slowView(); assert.equal(last.slow, null); assert.ok("problem" in v); assert.match(v.problem, /illisibles/); assert.equal(last.equity(), START); assert.equal(readFileSync(path, "utf8"), "x", "rien n'est effacé");
});

test("une panne du compte lent ne gêne pas le compte rapide, et prévient une seule fois", async () => {
  const w = world({ btc: hours([...calm(N), FLAT]) }); w.set(SIGNAL - 12 * HOUR); const bot = await w.open();
  bot.slow!.tick = () => { throw new Error("cassé"); };
  await w.until(bot, SIGNAL - HOUR);
  assert.equal(w.sent.filter((x) => x.startsWith("🚨")).length, 1); assert.match(w.sent.find((x) => x.startsWith("🚨"))!, /compte lent.*cassé/i); assert.ok(w.now - bot.lastTick < 2 * HOUR);
});

/** Prix au hasard, toujours les mêmes, avec des accélérations et de gros volumes : les bots du compte rapide y trouvent des bougies d'élan. */
function walk(n: number, seed: number, start: number): Candle[] {
  let x = seed, p = start, push = 0; const rnd = () => (x = (x * 16807) % 2147483647) / 2147483647;
  return Array.from({ length: n }, (_, i) => {
    if (i % 30 === 0) push = (rnd() - 0.45) * 0.04;
    const o = p, fast = i % 30 < 3; p *= 1 + (rnd() - 0.499) * 0.01 + (fast ? push : 0);
    return { t: D0 + i * HOUR, o, h: Math.max(o, p) * (1 + rnd() * 0.002), l: Math.min(o, p) * (1 - rnd() * 0.002), c: p, v: fast ? 300 : 80 + rnd() * 40 };
  });
}
test("le compte rapide est le même au centime près, avec ou sans compte lent", async () => {
  const charts = { btc: walk(250 * 24, 11, 60_000), eth: walk(250 * 24, 12, 3000), sol: walk(250 * 24, 13, 150) }, runs = [];
  for (const slow of [false, true]) {
    const w = world(charts, slow); w.set(D0 + 226 * DAY); const bot = new TradingBot(w.deps); await bot.start();
    for (const x of bot.state.exam!.bots) x.ok = true; bot.state.exam!.at = Infinity; // les deux bots tradent, quel que soit leur passé
    await w.until(bot, D0 + 249 * DAY); runs.push({ w, bot });
  }
  const [a, b] = runs as [typeof runs[0], typeof runs[0]];
  assert.ok(a!.bot.state.closed.length > 8, `${a!.bot.state.closed.length} trades : assez pour comparer`); assert.ok(b!.bot.slow!.state.open.length + b!.bot.slow!.state.closed.length > 0, "le compte lent a travaillé");
  assert.deepEqual(b!.bot.state, a!.bot.state); assert.equal(a!.bot.slow, null);
  const own = (l: string[]) => l.filter((x) => !/^\S+ Compte lent/.test(x)).map((x) => x.replace(/ Compte lent : [^.]*\./, ""));
  assert.deepEqual(own(b!.w.sent), own(a!.w.sent)); assert.deepEqual(b!.w.logs.filter((x) => !/compte lent/i.test(x)), a!.w.logs);
});

test("page du compte lent : ligne d'achat, distance, et journées du graphique", async () => {
  const w = world({ btc: hours([...calm(N), UP, FLAT, FLAT]), eth: hours([...calm(N), ...calm(3)]) }); w.set(SIGNAL - HOUR);
  const bot = await w.open(); await w.until(bot, SIGNAL + 3 * HOUR);
  const v = bot.slowView(); assert.ok("markets" in v);
  const m = (id: string) => v.markets.find((x) => x.id === id)!, t = v.open[0]!;
  assert.deepEqual([m("eth").line, m("eth").held, m("btc").held, m("or").line], [1005, false, true, null]); near(m("eth").gap!, 0.5); assert.equal(m("btc").line, 1030);
  near(v.invested, t.invested); assert.ok(v.invested <= SLOW_START / 2 + 1); assert.deepEqual([v.start, v.closedCount], [SLOW_START, 0]);
  const c = await bot.liveCandles("btc", "lent"), last = c.candles.at(-1)!; assert.equal(last.t, SIGNAL); assert.equal(c.candles.length, c.line!.length); assert.equal(c.line!.at(-1), 1030); assert.equal(c.line![0], null);
  const r = await bot.candles("btc", t.id); assert.ok(r.candles.length > 50 && r.candles.at(-1)!.t === SIGNAL); assert.equal(r.line!.length, r.candles.length);
  assert.equal(SLOW_PARAMS.stopAtr, 1.5);
});

test("un seul code d'accès pour les deux comptes, et des boutons séparés", async () => {
  const w = world({ btc: hours(calm(N)) }); w.set(D0 + (N - 1) * DAY); const bot = await w.open(), code = "0123456789abcdef", server = serveTrading(0, bot, () => {}, code);
  await new Promise((r) => server.once("listening", r));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`, cookie = `bot_trading=${code}`, get = (p: string, h = {}) => fetch(url + p, { headers: { cookie, ...h } }), post = (p: string, h = {}) => fetch(url + p, { method: "POST", headers: { origin: url, "x-bot": "1", cookie, ...h } });
  try {
    for (const p of ["/", "/page/style.css", "/state", "/lent/state", "/terminal"]) assert.equal((await fetch(url + p)).status, 401, p);
    const page = await get("/"), html = await page.text(); assert.equal(page.status, 200); assert.ok(html.includes('src="/page/terminal.js"') && !html.includes(code));
    const css = await get("/page/style.css"); assert.deepEqual([css.status, css.headers.get("content-type")], [200, "text/css; charset=utf-8"]);
    for (const p of ["/page/inconnu.js", "/page/..%2fweb.ts", "/page/", "/lent", "/t/titres"]) assert.equal((await get(p)).status, 404, p);
    const shell = await (await get("/terminal")).json(); assert.deepEqual(shell.accounts.map((a: { id: string; equity: number }) => [a.id, a.equity]), [["rapide", START], ["lent", SLOW_START]]);
    assert.equal((await (await get("/lent/state")).json()).start, SLOW_START); assert.equal((await get("/candles?market=btc&frame=lent")).status, 200);
    assert.equal((await post("/lent/pause", { origin: "http://mechant.example" })).status, 403); assert.equal(bot.slow!.state.paused, false);
    assert.equal((await post("/lent/pause")).status, 200); assert.deepEqual([bot.slow!.state.paused, bot.state.paused], [true, false]);
    assert.equal((await post("/lent/resume")).status, 200); assert.equal((await post("/pause")).status, 200); assert.deepEqual([bot.slow!.state.paused, bot.state.paused], [false, true]);
    assert.equal((await post("/lent/closeall")).status, 200); assert.equal(bot.slow!.state.paused, true); assert.equal((await post("/lent/exam")).status, 404);
  } finally { server.close(); }
});
