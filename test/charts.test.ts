import assert from "node:assert/strict";
import { test } from "node:test";
import { addPrice, Charts, fillGaps, mergeHistory, type Candle } from "../src/charts.ts";

const M = 60_000, A = "A".repeat(40), B = "B".repeat(40);

test("charts : les prix en direct forment des bougies d'une minute", () => {
  let c: Candle[] = [];
  for (const [p, at] of [[10, 0], [12, 5000], [9, 9000], [11, M + 1]] as const) c = addPrice(c, p, at);
  assert.deepEqual(c, [[0, 10, 12, 9, 9, 0], [M, 9, 11, 9, 11, 0]]);
  assert.deepEqual(addPrice(c, 50, 3), c, "un prix en retard est ignoré");
});

test("charts : l'historique complète, le direct garde la minute en cours", () => {
  const live: Candle[] = [[M, 5, 5, 5, 5, 0], [2 * M, 5, 9, 5, 9, 0]];
  assert.deepEqual(mergeHistory(live, [[2 * M, 6, 7, 4, 7, 30], [M, 4, 6, 4, 6, 20], [0, 4, 4, 4, 4, 10]], 2 * M + 5),
    [[0, 4, 4, 4, 4, 10], [M, 4, 6, 4, 6, 20], [2 * M, 6, 9, 4, 9, 30]]);
});

test("charts : une minute sans échange prolonge le prix", () => {
  assert.deepEqual(fillGaps([[0, 1, 2, 1, 2, 5]], 2 * M, 3), [[0, 1, 2, 1, 2, 5], [M, 2, 2, 2, 2, 0], [2 * M, 2, 2, 2, 2, 0]]);
  assert.deepEqual(fillGaps([], M, 3), []);
});

test("charts : choix des tokens, lecture des deux sources, pannes sans bruit", async (t) => {
  const logs: string[] = [], charts = new Charts((x) => logs.push(x));
  charts.mark(A, 5, "buy", "Bob");
  assert.deepEqual(charts.choose([B], [A, B]), [B, A]);
  let down = false;
  const urls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    urls.push(url);
    if (down) return new Response("", { status: 404 });
    if (url.includes("geckoterminal")) return new Response(JSON.stringify({ data: { attributes: { ohlcv_list: [[60, 1, 3, 1, 2, 7], [0, 1, 1, 1, 1, 4]] } } }));
    const pair = (pairAddress: string, usd: number, priceUsd: string) => ({ pairAddress, baseToken: { address: A, symbol: "AA" }, priceUsd, liquidity: { usd }, fdv: 100 });
    return new Response(JSON.stringify([pair("petite", 1, "9"), pair("grande", 50, "2.5")]));
  });
  const now = () => 2 * M + 1;
  await charts.prices([A], now);
  await charts.history([A], now);
  assert.match(urls[1]!, /pools\/grande\/ohlcv\/minute/);
  const [v] = charts.view([A, B], () => [], now());
  assert.deepEqual(v!.candles, [[0, 1, 1, 1, 1, 4], [M, 1, 3, 1, 2, 7], [2 * M, 2.5, 2.5, 2.5, 2.5, 0]]);
  assert.deepEqual(v!.marks, [{ at: 5, side: "buy", who: "Bob", bot: false }]);
  await charts.history([A], now);
  assert.equal(urls.length, 2, "pas de nouvelle demande trop tôt");
  down = true;
  await charts.prices([A], now); await charts.prices([A], now);
  assert.equal(logs.length, 1);
  assert.equal(charts.view([A], () => [], now()).length, 1, "le dernier chart reste affiché");
});
