import assert from "node:assert/strict";
import { test } from "node:test";
import { ConfigSchema } from "../src/config.ts";
import { CHAINS, type Security } from "../src/evm.ts";
import { findEvmCa, judgeEvm, type DexToken, type EvmFacts } from "../src/evmscan.ts";
import { createScanner } from "../src/scan.ts";
import { parseCa } from "../src/telegram.ts";

const cfg = ConfigSchema.parse({ wallets: ["A", "B"].map((c) => ({ address: c.repeat(40), label: c })) }).safety;
const CA = "0x" + "c3".repeat(20), Z = "0x" + "0".repeat(40), NOW = 1e12;
const token: DexToken = { chainId: "ethereum", baseToken: { address: CA, name: "Test", symbol: "TST" }, liquidity: { usd: 1e6 }, pairCreatedAt: NOW - 9e8, priceChange: { h24: 5 }, marketCap: 1e6 };
const safe: Security = { is_open_source: "1", is_honeypot: "0", is_mintable: "0", buy_tax: "0", sell_tax: "0", owner_address: Z, holder_count: "5000", holders: [{ address: CA, percent: 0.02, is_contract: 0 }] };
const see = (s: Partial<Security> | null = {}, f: Partial<EvmFacts> = {}, t: Partial<DexToken> = {}) =>
  judgeEvm({ ...token, ...t }, { listed: true, security: s && { ...safe, ...s }, others: [], lossPct: 2, buyers: [], results: [], ...f }, CHAINS[0]!, cfg, 30, NOW);
const bad = (r: ReturnType<typeof see>) => r.points.filter((p) => p.level === "bad").map((p) => p.text).join(" | ");

test("CA 0x : trouvée dans un texte ou un lien", () => {
  assert.equal(findEvmCa(`regarde ${CA.toUpperCase().replace("0X", "0x")} !`), CA);
  assert.equal(findEvmCa(`https://dexscreener.com/ethereum/${CA}?a=1`), CA);
  assert.equal(findEvmCa("0x" + "ab".repeat(32)), "0x" + "ab".repeat(32));
  for (const no of ["", CA.slice(0, 30), CA + "a", "x" + CA]) assert.equal(findEvmCa(no), null);
  assert.equal(parseCa({ text: CA, chat: { id: 7 }, date: 100 }, "7", 0), CA);
});

test("vérification 0x : verdicts et pièges", () => {
  assert.deepEqual([see().title, see().risk.level, see().danger], ["VÉRIFIÉ", 1, 0]);
  assert.deepEqual([see({}, { listed: false }).title, see({}, { listed: false }).risk.level], ["PAS VÉRIFIÉ", 2]);
  for (const [s, why] of [[{ is_honeypot: "1" }, /Piège/], [{ is_open_source: "0" }, /caché/], [{ hidden_owner: "1" }, /propriétaire/], [{ sell_tax: "0.4" }, /40 % à la vente/], [{ honeypot_with_same_creator: "1" }, /déjà fait/], [{ creator_percent: "0.2" }, /garde 20 %/]] as const) assert.match(bad(see(s)), why);
  assert.equal(see({ is_honeypot: "1" }).risk.level, 3);
  assert.match(see({ is_honeypot: "1" }).risk.lines[0]!, /bloquée/);
  assert.match(bad(see({}, {}, { liquidity: { usd: 10 } })), /Liquidité/); assert.match(bad(see({}, { lossPct: "no-route" })), /Aucune pool/);
  assert.match(bad(see({}, {}, { priceChange: { h24: -80 } })), /perdu 80/);
});

test("vérification 0x : droits abandonnés moins graves, sauf propriétaire caché", () => {
  assert.equal(see({ is_blacklisted: "1" }).danger, 0);
  assert.match(bad(see({ is_blacklisted: "1", owner_address: CA })), /bloquer des wallets/);
  assert.match(bad(see({ is_blacklisted: "1", owner_address: undefined })), /bloquer des wallets/);
  assert.match(bad(see({ is_blacklisted: "1", can_take_back_ownership: "1" })), /bloquer des wallets/);
});

test("vérification 0x : une donnée absente n'est jamais présentée comme bonne", () => {
  const r = see(null, { listed: null, others: null, lossPct: null }, { liquidity: null, pairCreatedAt: null });
  assert.deepEqual(r.points.filter((p) => p.level === "good"), []);
  assert.equal(r.title, "VÉRIFICATION INCOMPLÈTE"); assert.match(r.advice, /Réessaie/); assert.equal(r.risk.level, 2);
  assert.match(see({ is_honeypot: undefined }).advice, /Réessaie/);
});

test("vérification 0x : repère une copie", () => {
  const other = { ...token, baseToken: { ...token.baseToken, address: Z, symbol: "tst" }, liquidity: { usd: 5e6 } };
  assert.match(bad(see({}, { listed: false, others: [other] })), /Copie possible/);
  assert.equal(see({}, { others: [other] }).danger, 0);
});

test("mauvais réseau : la page Solana le dit", async () => {
  await assert.rejects(createScanner({} as never)(CA), /Ethereum ou Robinhood/);
});
