import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { ConfigSchema } from "../src/config.ts";
import { NoRouteError } from "../src/market.ts";
import { asText, createScanner, findCa, judge, record, type Facts, type TokenInfo } from "../src/scan.ts";
import { parseCa } from "../src/telegram.ts";
import { serve } from "../src/web.ts";

const cfg = ConfigSchema.parse({ wallets: ["A", "B"].map((c) => ({ address: c.repeat(40), label: c })) }).safety;
const CA = "94GotaoBMubQDciUmNKY4xTrW4PFRog8THu9YMsDpump", NOW = Date.parse("2026-01-10T00:00:00Z");
const token: TokenInfo = {
  id: CA, name: "Test", symbol: "TST", isVerified: true, twitter: "https://x.com/test", mcap: 1e6, liquidity: 1e6, holderCount: 5000,
  createdAt: "2026-01-01T00:00:00Z", audit: { topHoldersPercentage: 5 },
};
const facts: Facts = { others: [], mint: { mintAuthority: null, freezeAuthority: null, extensions: [] }, lossPct: 1, buyers: [], results: [] };
const see = (t: Partial<TokenInfo> = {}, f: Partial<Facts> = {}) => judge({ ...token, ...t }, { ...facts, ...f }, cfg, 30, NOW);

test("CA : trouvée dans un message ou un lien, sinon rien", () => {
  assert.equal(findCa(`regarde ${CA} stp`), CA);
  assert.equal(findCa(`https://dexscreener.com/solana/${CA}?x=1`), CA);
  for (const bad of ["", "bonjour", CA.slice(0, 20), CA + CA, "0xEf3702b039C411f86D908505E4c1b57947CA1e18"]) assert.equal(findCa(bad), null, bad);
});

test("vérification : verdict selon Jupiter et les risques", () => {
  assert.equal(see().title, "VÉRIFIÉ");
  assert.equal(see({ isVerified: null }).title, "PAS VÉRIFIÉ");
  const bad: [Partial<TokenInfo>, Partial<Facts>][] = [
    [{ liquidity: 10 }, {}], [{ stats5m: { priceChange: -60 } }, {}], [{ stats24h: { priceChange: -85 } }, {}], [{ audit: { topHoldersPercentage: 5, devBalancePercentage: 20 } }, {}],
    [{}, { lossPct: "no-route" }], [{}, { lossPct: 80 }],
    [{}, { mint: { mintAuthority: "X", freezeAuthority: null, extensions: [] } }], [{}, { mint: { mintAuthority: null, freezeAuthority: "X", extensions: [] } }],
    [{}, { mint: { mintAuthority: null, freezeAuthority: null, extensions: ["transferHook"] } }],
  ];
  const whales = { audit: { topHoldersPercentage: 90 } };
  assert.deepEqual([see(whales).danger, see({ ...whales, isVerified: false }).danger], [0, 1]);
  for (const [t, f] of bad) {
    assert.equal(see(t, f).danger, 1, JSON.stringify([t, f]));
    assert.equal(see(t, f).title, "VÉRIFIÉ, mais attention");
    assert.equal(see({ ...t, isVerified: false }, f).title, "PAS VÉRIFIÉ, risqué");
  }
});

test("vérification : repère une copie, mais pas pour le token vérifié", () => {
  const other = { ...token, id: "B".repeat(44), symbol: "tst", mcap: 5e6 };
  assert.match(see({ isVerified: false }, { others: [other] }).points[0]!.text, /^Copie possible/);
  assert.match(see({ isVerified: false }, { others: [{ ...other, isVerified: false }] }).points[0]!.text, /plus gros/);
  assert.equal(see({}, { others: [other] }).danger, 0);
  assert.equal(see({ isVerified: false }, { others: [{ ...other, symbol: "AUTRE" }] }).danger, 0);
});

test("vérification : une donnée absente n'est jamais présentée comme bonne", () => {
  const r = see({ isVerified: false, liquidity: null, audit: null, createdAt: null }, { others: null, mint: null, lossPct: null });
  assert.equal(r.points.some((p) => p.level === "good" && !/détenteurs/.test(p.text)), false);
  assert.match(r.advice, /Réessaie/);
  assert.match(asText(r), /PAS VÉRIFIÉ[\s\S]*🟠[\s\S]*94Gota/);
});

const scanner = (over: object = {}) => createScanner({
  jupiter: { tokens: async (q: string) => (q === CA || q === "TST" ? [token] : []), buy: async () => 5n, sell: async () => 0.099 },
  rpc: { call: async () => ({ value: { data: { parsed: { type: "mint", info: { mintAuthority: null, freezeAuthority: null, supply: "1" } } } } }) } as never,
  safety: cfg, stopLossPct: 30, results: () => [], buyers: () => ["Ansem"], trading: () => false, ...over,
});

test("scanner : phrases claires, et priorité aux ventes du bot", async () => {
  const r = await scanner()(CA);
  assert.equal(r.title, "VÉRIFIÉ");
  assert.ok(r.points.some((p) => p.text.includes("Ansem")));
  await assert.rejects(scanner()("salut"), /CA en entier/);
  await assert.rejects(scanner()("C".repeat(44)), /Aucun token/);
  const calls = { tokens: async () => [token], buy: async () => { throw new NoRouteError("x"); }, sell: async () => 0 };
  assert.match((await scanner({ jupiter: calls })(CA)).points[0]!.text, /Aucune route/);
  assert.ok((await scanner({ jupiter: calls, trading: () => true })(CA)).points.some((p) => p.text === "Revente non testée"));
  const scan = scanner(), first = scan(CA);
  await assert.rejects(scan(CA), /déjà/);
  await first; await scan(CA);
});

test("CA envoyée sur Telegram : seulement depuis le bon chat", () => {
  const m = (text: string, id = 7, date = 100) => parseCa({ text, chat: { id }, date }, "7", 50_000);
  assert.equal(m(CA), CA); assert.equal(m(CA, 8), null); assert.equal(m(CA, 7, 10), null); assert.equal(m("/status"), null);
});

test("tableau de bord : vérifie une CA, refuse les autres sites et les textes trop longs", async () => {
  const server = serve(0, () => ({}), () => {}, () => {}, { check: scanner() });
  await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (body: string, origin = url) => fetch(`${url}/check`, { method: "POST", headers: { "x-bot": "1", origin }, body });
  assert.equal((await (await post(CA)).json() as { mint: string }).mint, CA);
  assert.equal((await post(CA, "http://evil.com")).status, 403);
  const bad = await post("salut"); assert.equal(bad.status, 400); assert.match(await bad.text(), /CA en entier/);
  assert.equal((await post("a".repeat(5000))).status, 400);
  server.close(); server.closeAllConnections();
});

test("vérification : risque de perte chiffré, jamais annoncé comme faible", () => {
  assert.equal(see().risk.title, "Risque de perte MODÉRÉ");
  assert.equal(see({ isVerified: false }).risk.level, 2);
  assert.equal(see({}, { lossPct: null }).risk.level, 2);
  assert.equal(see({ isVerified: false, liquidity: 10 }).risk.level, 3);
  assert.equal(see({ liquidity: 10 }).risk.level, 2);
  assert.match(see({}, { lossPct: "no-route" }).risk.lines[0]!, /bloquée/);
  const lines = see({}, { lossPct: 3 }).risk.lines.join(" ");
  assert.match(lines, /0,003 SOL/); assert.match(lines, /environ 0,03 SOL/);
});

test("winrate : aucun chiffre avant 30 trades, puis le vrai bilan", () => {
  assert.deepEqual(record(Array(29).fill(1)).length, 1); assert.match(record([])[0]!, /Pas encore/);
  const r = record([...Array(10).fill(0.03), ...Array(20).fill(-0.01)]).join(" ");
  assert.match(r, /33 % sur 30/); assert.match(r, /plus de 25 %/); assert.match(r, /pas les chances/);
  assert.equal(record(Array(30).fill(1)).length, 2);
});
