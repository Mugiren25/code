import assert from "node:assert/strict";
import { test } from "node:test";
import { detect, Flow, MIN_SWAPS, parseSwaps, type Swap } from "../src/flow.ts";

const MINT = "M".repeat(44);
const swap = (i: number, over: Partial<Swap> = {}): Swap => ({ signature: `s${i}`, at: i, slot: i, wallet: `w${i}`, side: "buy", amount: 10, sol: 1, ...over });
const many = (n: number, f: (i: number) => Partial<Swap> = () => ({})) => Array.from({ length: n }, (_, i) => swap(i, f(i)));
const bad = (s: Swap[], creator: string | null = null) => detect(s, 0, creator).points.filter((p) => p.level === "bad").map((p) => p.text).join("|");

const bal = (owner: string, amount: string) => ({ accountIndex: 3, mint: MINT, owner, uiTokenAmount: { amount, decimals: 0 } });
const tx = (id: string, over: { sol?: number; signers?: string[] } = {}) => {
  const signers = over.signers ?? ["A"], keys = [...signers, "POOL"], sol = over.sol ?? 1;
  return {
    slot: 9, blockTime: 1, transaction: { signatures: [id], message: { accountKeys: keys.map((pubkey) => ({ pubkey, signer: pubkey !== "POOL" })) } },
    meta: { err: null, fee: 0, preBalances: keys.map(() => 5e9), postBalances: keys.map((k) => 5e9 - (k === "POOL" ? 0 : sol * 1e9)),
      preTokenBalances: [bal("POOL", "100")], postTokenBalances: [bal("POOL", "50"), ...signers.map((s) => bal(s, "25"))] },
  };
};

test("transactions : lit les signataires, pas la pool", () => {
  assert.deepEqual(parseSwaps(tx("x", { signers: ["A", "B"] }), MINT).swaps.map((s) => [s.wallet, s.side, s.amount, s.sol]), [["A", "buy", 25, 1], ["B", "buy", 25, 1]]);
  assert.deepEqual(parseSwaps(tx("x", { sol: 0.0001 }), MINT), { swaps: [], tiny: true });
  assert.deepEqual(parseSwaps(tx("x"), "autre"), { swaps: [], tiny: false });
});

test("manipulation : marché normal, puis chaque signe séparément", () => {
  assert.equal(detect(many(40), 0, null).title, "RIEN DE SUSPECT VU");
  assert.equal(detect(many(MIN_SWAPS - 1), 0, null).level, "wait");
  assert.match(bad(many(40, (i) => ({ wallet: `w${i >> 1}`, side: i % 2 ? "sell" : "buy" }))), /revendent/);
  assert.match(bad(many(40, (i) => (i ? {} : { amount: 1000 }))), /plus gros wallet/);
  assert.match(bad(many(40, (i) => ({ wallet: `w${i % 6}` }))), /6 wallets différents/);
  assert.match(bad(many(40, (i) => ({ slot: i >> 2 }))), /même instant/);
  assert.match(bad(many(40, (i) => (i ? {} : { wallet: "dev", side: "sell" })), "dev"), /créateur a vendu/);
  assert.match(bad([swap(0, { wallet: "dev", side: "sell" })], "dev"), /créateur a vendu/);
  assert.equal(detect(many(40), 40, null).level, "warn");
});

test("suivi : lit les nouvelles transactions une fois, s'arrête, reprend, change de token", async () => {
  let sigs = ["s2", "s1"]; const asked: string[] = [], until: unknown[] = [];
  const flow = new Flow({ call: async (m, p) => {
    if (m === "getTransaction") { asked.push(p[0] as string); return p[0] === "vide" ? null : tx(p[0] as string); }
    const u = (p[1] as { until?: string }).until; until.push(u);
    return sigs.slice(0, u ? sigs.indexOf(u) : undefined).map((signature) => ({ signature, err: null }));
  } }, () => {}, 0);
  await flow.tick(); assert.equal(flow.view(), null);
  flow.start(MINT, "Test", null);
  await flow.tick(); assert.deepEqual(asked, ["s1", "s2"]);
  await flow.tick(); assert.equal(asked.length, 2);
  sigs = ["vide", "s3", ...sigs]; await flow.tick();
  assert.deepEqual([flow.view()!.read, flow.view()!.skipped], [3, 1]);
  flow.stop(); sigs = ["s5", ...sigs]; await flow.tick();
  assert.deepEqual([flow.view()!.read, flow.view()!.active], [3, false]);
  flow.resume(); await flow.tick(); assert.equal(flow.view()!.read, 4);
  sigs = [...Array.from({ length: 30 }, (_, i) => `n${i}`), ...sigs]; await flow.tick();
  assert.deepEqual([flow.view()!.read, flow.view()!.skipped], [16, 19]);
  flow.start("N".repeat(44), "Autre", null); assert.equal(flow.view()!.read, 0);
});

test("suivi : une panne de Solana est affichée, pas cachée", async () => {
  const flow = new Flow({ call: async () => { throw new Error("x"); } }, () => {}, 0);
  flow.start(MINT, "Test", null); await flow.tick();
  assert.match(flow.view()!.error!, /ne répond pas/);
});
