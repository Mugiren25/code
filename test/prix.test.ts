import assert from "node:assert/strict";
import { test } from "node:test";
import { DAY, fetchChart, fetchQuotes, HOUR, marketOf, MARKETS, parseDeribit, withVolume, type Candle, type Chart } from "../src/trading/data.ts";

const T0 = Date.UTC(2026, 0, 5), MIN = 60_000, bar = (i: number, v = 1, p = 100): Candle => ({ t: T0 + i * HOUR, o: p, h: p + 1, l: p - 1, c: p, v });
const page = (i: number, n: number, p = 100) => { const k = Array.from({ length: n }, (_, j) => i + j); return { usOut: (T0 + 5 * HOUR + 90_000) * 1000, result: { status: "ok", ticks: k.map((x) => T0 + x * HOUR), open: k.map(() => p), high: k.map(() => p + 1), low: k.map(() => p - 1), close: k.map((x) => p + x / 100), volume: k.map((x) => 10 + x) } }; };
const yahoo = (symbol: string, at: number, volume: number | null) => ({ chart: { result: [{ meta: { symbol, regularMarketPrice: 7, regularMarketTime: at / 1000 }, timestamp: [0, 1, 2].map((i) => (T0 + i * HOUR) / 1000), indicators: { quote: [{ open: [7, 7, 7], high: [8, 8, 8], low: [6, 6, 6], close: [7, 7, 7], volume: [volume, volume, volume] }] } }] } });
/** Remplace Internet pendant un essai. `answer` rend la réponse, ou rien si le site est en panne. */
async function online<T>(answer: (u: URL) => unknown, run: (asked: URL[]) => Promise<T>): Promise<T> {
  const was = globalThis.fetch, asked: URL[] = [];
  globalThis.fetch = (async (input: string) => { const u = new URL(input); asked.push(u); const a = answer(u); if (a === undefined) throw new TypeError("en panne"); return Response.json(a); }) as typeof fetch;
  try { return await run(asked); } finally { globalThis.fetch = was; }
}

test("Deribit : pages réunies, bougie en cours à part, page vide ignorée", () => {
  const empty = { usOut: 1, result: { status: "no_data", ticks: [], open: [], high: [], low: [], close: [], volume: [] } }, c = parseDeribit([empty, page(0, 3), page(2, 4)], HOUR);
  assert.deepEqual(c.candles.map((b) => [(b.t - T0) / HOUR, b.v]), [[0, 10], [1, 11], [2, 12], [3, 13], [4, 14]]);
  assert.equal(c.current!.t, T0 + 5 * HOUR); assert.equal(c.price, 100.05); assert.equal(c.at, T0 + 5 * HOUR + 90_000);
  assert.throws(() => parseDeribit([empty], HOUR), /prix absent/); assert.throws(() => parseDeribit([{}], HOUR), /prix absent/);
});

test("cryptos : Deribit d'abord, tout l'historique en plusieurs demandes", async () => {
  await online((u) => (u.hostname === "www.deribit.com" ? page(0, 6) : undefined), async (asked) => {
    const c = await fetchChart(marketOf("btc"), "1h", "max");
    assert.equal(c.candles.at(-1)!.v, 14); assert.ok(asked.length > 10); assert.ok(asked.every((u) => u.searchParams.get("instrument_name") === "BTC-PERPETUAL" && u.searchParams.get("resolution") === "60"));
    const from = asked.map((u) => Number(u.searchParams.get("start_timestamp"))); assert.equal(from[0], Date.UTC(2020, 0, 1)); assert.ok(from.slice(1).every((t, i) => t - from[i]! <= 5000 * HOUR), "aucun trou entre deux pages");
    asked.length = 0; await fetchChart(marketOf("sol"), "1m", "1d"); assert.equal(asked.length, 1); assert.equal(asked[0]!.searchParams.get("resolution"), "1");
  });
});

test("cryptos : Deribit en panne, les prix viennent de Yahoo et les volumes de Kraken", async () => {
  const at = T0 + 3 * HOUR + MIN, kraken = { error: [], result: { XXBTZUSD: [0, 1, 2, 3].map((i) => [(T0 + i * HOUR) / 1000, "7", "8", "6", "7", "7", String(50 + i), 9]), last: 1 } };
  await online((u) => (u.hostname === "api.kraken.com" ? kraken : u.hostname === "query1.finance.yahoo.com" ? yahoo("BTC-USD", at, 99) : undefined), async (asked) => {
    const c = await fetchChart(marketOf("btc"), "1h", "max"); assert.deepEqual(c.candles.map((b) => [b.c, b.v]), [[7, 50], [7, 51], [7, 52]]);
    assert.equal(asked.find((u) => u.hostname.startsWith("query1"))!.searchParams.get("range"), "730d");
  });
  // Kraken en panne aussi : le volume de Yahoo est faux une heure sur deux, il vaut donc zéro.
  await online((u) => (u.hostname === "query1.finance.yahoo.com" ? yahoo("BTC-USD", at, 99) : undefined), async () => assert.deepEqual((await fetchChart(marketOf("btc"), "1h", "5d")).candles.map((b) => b.v), [0, 0, 0]));
  await online(() => undefined, async () => { await assert.rejects(fetchChart(marketOf("btc"), "1h", "5d"), /injoignable/); });
});

test("EUR/USD : le volume vient du contrat à terme, et une heure attend que ce contrat l'ait finie", () => {
  const spot = (min: number): Chart => ({ candles: [bar(0, 0), bar(1, 0), bar(2, 0)], price: 100, at: T0 + 3 * HOUR + min * MIN, current: bar(3, 0) }), future = (min: number, n: number): Chart => ({ candles: [bar(0, 40), bar(1, 41), bar(2, 42)].slice(0, n), price: 100, at: T0 + 3 * HOUR + min * MIN, current: bar(n, 7) });
  const v = (c: Chart) => c.candles.map((b) => b.v);
  // 15:01 : le contrat à terme a 10 minutes de retard, l'heure de 14:00 n'est pas encore complète.
  const wait = withVolume(spot(1), future(-9, 2)); assert.deepEqual(v(wait), [40, 41]); assert.equal(wait.at, T0 + 3 * HOUR - 9 * MIN); assert.equal(wait.price, 100);
  assert.deepEqual(v(withVolume(spot(11), future(1, 3))), [40, 41, 42]);
  // Contrat à terme fermé (pause du soir) : ce qu'il a échangé pendant cette heure est définitif.
  const shut = withVolume(spot(21), future(-1, 2)); assert.deepEqual(v(shut), [40, 41, 7]); assert.equal(shut.at, T0 + 3 * HOUR + 21 * MIN);
  // Heure absente du contrat à terme : volume inconnu.
  assert.deepEqual(v(withVolume(spot(30), { ...future(30, 3), candles: [bar(1, 41)], current: null })), [0, 41, 0]);
});

test("EUR/USD : lu chez Yahoo avec son contrat à terme, et sans volume si celui-ci est en panne", async () => {
  const at = T0 + 3 * HOUR + 30 * MIN, m = marketOf("eurusd"), read = (down: boolean) => online((u) => { const s = decodeURIComponent(u.pathname.split("/").at(-1)!); return s === "6E=F" ? (down ? undefined : yahoo(s, at, 500)) : yahoo(s, at, 0); }, () => fetchChart(m, "1h", "5d"));
  assert.deepEqual((await read(false)).candles.map((b) => b.v), [500, 500, 500]); assert.deepEqual((await read(true)).candles.map((b) => b.v), [0, 0, 0]);
});

test("prix en direct : Deribit pour les cryptos, Yahoo pour le reste, et chacun peut tomber en panne", async () => {
  const at = T0 / 1000, spark = { spark: { result: MARKETS.map((m) => ({ symbol: m.yahoo, response: [{ meta: { regularMarketPrice: 10, regularMarketTime: at } }] })) } }, ticker = { result: { last_price: 20, timestamp: T0 + 5 } };
  const read = (down: string) => online((u) => (u.hostname.includes(down) ? undefined : u.hostname === "www.deribit.com" ? ticker : spark), fetchQuotes);
  const both = await read("rien"); assert.equal(both.size, MARKETS.length); assert.deepEqual(both.get("btc"), { price: 20, at: T0 + 5 }); assert.equal(both.get("or")!.price, 10);
  assert.equal((await read("deribit")).get("btc")!.price, 10); assert.deepEqual([...(await read("yahoo")).keys()], ["btc", "eth", "sol"]);
  await assert.rejects(read("."), /injoignable|aucun prix/i);
});

test("les marchés : 11, chacun avec son code, et le S&P 500 en plus", () => {
  assert.equal(MARKETS.length, 11); assert.equal(marketOf("sp500").yahoo, "ES=F"); assert.equal(new Set(MARKETS.map((m) => m.yahoo)).size, 11);
  assert.deepEqual(MARKETS.filter((m) => m.group === "crypto").map((m) => m.deribit), ["BTC-PERPETUAL", "ETH-PERPETUAL", "SOL_USDC-PERPETUAL"]); assert.equal(DAY, 24 * HOUR);
});
