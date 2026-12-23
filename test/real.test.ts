import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import { test } from "node:test";
import { ConfigSchema } from "../src/config.ts";
import { Engine, type LiveExecution } from "../src/engine.ts";
import { notReady } from "../src/real.ts";
import { newState } from "../src/store.ts";
import { Trader, UncertainError } from "../src/trader.ts";
import { base58Decode, base58Encode, Wallet } from "../src/wallet.ts";

const A = "A".repeat(40), B = "B".repeat(40), M = "M".repeat(40), MIN = 60_000;
const SYSTEM = "11111111111111111111111111111111";
function newKey() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519"), j = privateKey.export({ format: "jwk" });
  return { publicKey, secret: base58Encode(Buffer.concat([Buffer.from(j.d!, "base64url"), Buffer.from(j.x!, "base64url")])) };
}
const flush = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };

test("base58 : aller-retour, zéros de tête compris", () => {
  assert.equal(base58Encode(new Uint8Array(32)), SYSTEM);
  assert.deepEqual(base58Decode(SYSTEM), Buffer.alloc(32));
});

test("clé : refuse phrase secrète, adresse et clé abîmée, sans jamais répéter la saisie", () => {
  const { secret } = newKey(), good = new Wallet(secret);
  const broken = base58Decode(secret); broken[40]! ^= 1;
  for (const [bad, why] of [["chat lune mot", /phrase secrète/], [good.address, /adresse publique/], [base58Encode(broken), /abîmée/], ["0OIl", /valide/]] as const) {
    assert.throws(() => new Wallet(bad), (e: Error) => why.test(e.message) && !e.message.includes(bad));
  }
});

const message = (payer: string, version = true) => Buffer.concat([Buffer.from([...(version ? [0x80] : []), 1, 0, 1, 2]), base58Decode(payer), Buffer.alloc(32), Buffer.alloc(40)]);
const unsigned = (m: Buffer, signers = 1) => Buffer.concat([Buffer.from([signers]), Buffer.alloc(64 * signers), m]).toString("base64");

test("signature : valide, et refusée si un autre compte paie ou signe", () => {
  const { secret, publicKey } = newKey(), w = new Wallet(secret);
  for (const v of [true, false]) {
    const m = message(w.address, v), s = w.signTransaction(unsigned(m));
    assert.ok(verify(null, m, publicKey, base58Decode(s.signature)));
  }
  assert.throws(() => w.signTransaction(unsigned(message(new Wallet(newKey().secret).address))), /autre payeur/);
  assert.throws(() => w.signTransaction(unsigned(message(w.address), 2)), /plusieurs signataires/);
});

function trader(over: Record<string, (p: any[]) => unknown> = {}, giveUpMs = 200) {
  const w = new Wallet(newKey().secret), calls: string[] = [], sent = new Set<string>();
  const answers: Record<string, (p: any[]) => unknown> = {
    getBalance: () => ({ value: 1e9 }),
    simulateTransaction: () => ({ value: { err: null, accounts: [{ lamports: 0.947e9, owner: SYSTEM }] } }),
    sendTransaction: (p) => { sent.add(p[0]); return "s"; },
    getSignatureStatuses: () => ({ value: [{ err: null, confirmationStatus: "confirmed" }] }),
    getBlockHeight: () => 1,
    getTransaction: () => ({
      blockTime: 1, meta: { err: null, fee: 5000, preBalances: [1e9], postBalances: [0.947e9], preTokenBalances: [],
        postTokenBalances: [{ accountIndex: 1, mint: M, owner: w.address, uiTokenAmount: { amount: "777", decimals: 0 } }] },
      transaction: { signatures: ["s"], message: { accountKeys: [{ pubkey: w.address }] } },
    }), ...over,
  };
  const rpc = { call: async (m: string, p: unknown[]) => { calls.push(m); return answers[m]!(p as any[]); } };
  const jupiter = { swap: async () => ({ transaction: unsigned(message(w.address)), lastValidBlockHeight: 100 }) };
  return { t: new Trader(rpc, jupiter, w, { maxBuySol: 0.1, pollMs: 1, giveUpMs }), calls, sent };
}

test("achat réel : montants lus sur la blockchain", async () => {
  const r = await trader().t.buy(M, 0.05);
  assert.equal(r.raw, 777n);
  assert.ok(Math.abs(r.costSol - 0.053) < 1e-9);
});

test("rien n'est envoyé si la limite, la répétition ou le coût posent problème", async () => {
  const sim = (value: object) => ({ simulateTransaction: () => ({ value }) });
  for (const [over, amount] of [
    [{}, 0.11],
    [sim({ err: { x: 1 }, accounts: null }), 0.05],
    [sim({ err: null, accounts: [{ lamports: 0.9e9, owner: SYSTEM }] }), 0.05],
    [sim({ err: null, accounts: [{ lamports: 0.947e9, owner: A }] }), 0.05],
  ] as const) {
    const { t, calls } = trader(over);
    await assert.rejects(t.buy(M, amount));
    assert.ok(!calls.includes("sendTransaction"));
  }
});

test("confirmation : renvoie la même transaction, distingue expirée et inconnue", async () => {
  let polls = 0;
  const slow = trader({ getSignatureStatuses: () => ({ value: [++polls < 4 ? null : { err: null, confirmationStatus: "confirmed" }] }) });
  await slow.t.buy(M, 0.05);
  assert.equal(slow.sent.size, 1);
  assert.ok(slow.calls.filter((c) => c === "sendTransaction").length >= 3);
  await assert.rejects(trader({ getSignatureStatuses: () => ({ value: [null] }), getBlockHeight: () => 200 }).t.buy(M, 0.05), /expirée/);
  await assert.rejects(trader({ getSignatureStatuses: () => { throw new Error("réseau"); } }, 30).t.buy(M, 0.05), UncertainError);
});

function live(over: Partial<LiveExecution> = {}, state = newState(1, Date.UTC(2026, 0, 1, 12))) {
  const w = { now: Date.UTC(2026, 0, 1, 12), price: 1, held: 0n, sol: 1, notes: [] as string[], sells: [] as bigint[] };
  const cfg = ConfigSchema.parse({ wallets: [{ address: A, label: "a" }, { address: B, label: "b" }], entry: { positionSol: 0.1, maxPositions: 1 }, costs: { slippagePct: 0, networkFeeSol: 0 } });
  const ex: LiveExecution = {
    reserveSol: 0.02,
    buy: async (_m, s) => { w.held = BigInt(Math.round((s / w.price) * 1e9)); return { raw: w.held, costSol: s + 0.003 }; },
    sell: async (_m, r) => { w.sells.push(r); w.held -= r; return (Number(r) / 1e9) * w.price; },
    balance: async () => w.held, solBalance: async () => w.sol, ...over,
  };
  const e = new Engine(cfg, state, {
    getPairs: async () => [{ address: "P", name: "C", symbol: "CHAT", liquidityUsd: 5e4, fdvUsd: 1, volume24hUsd: 1, createdAt: 0, links: [] }],
    checkSafety: async () => [], narrative: async () => ({ score: 80, theme: "", reason: "" }),
    quoteBuy: async (_m, s) => BigInt(Math.round((s / w.price) * 1e9)), quoteSell: async (_m, r) => (Number(r) / 1e9) * w.price,
    save: () => {}, journal: () => {}, notify: (t) => w.notes.push(t), log: () => {}, now: () => w.now, live: ex,
  });
  const trade = (wallet: string, mint = M) => e.onTrade({ side: "buy", wallet, mint, signature: "s", at: w.now, fraction: 1 });
  return { w, e, trade, open: async () => { await trade(A); await trade(B); } };
}

test("moteur réel : coût et vente réels, étiquette RÉEL", async () => {
  const { w, e, open } = live();
  await open();
  assert.ok(Math.abs(e.state.positions[M]!.costSol - 0.103) < 1e-9);
  w.price = 0.5; w.now += 2 * MIN; await e.tick(); await flush();
  assert.equal(e.state.positions[M], undefined);
  assert.ok(Math.abs(e.state.cashSol - (1 - 0.103 + 0.05)) < 1e-9);
  assert.ok(w.notes.every((n) => n.startsWith("[RÉEL]")));
});

test("moteur réel : une vente ratée est retentée même si le prix remonte, sans doublon", async () => {
  let fail = 2;
  const x = live();
  const tries: number[] = [];
  (x.e as any).d.live.sell = async (_m: string, r: bigint, f: number) => { tries.push(f); if (fail-- > 0) throw new Error("non"); x.w.held -= r; return 0.1; };
  await x.open();
  x.w.price = 0.5; x.w.now += 2 * MIN; await x.e.tick(); await flush();
  x.w.price = 1;
  await x.e.tick(); await flush();
  assert.deepEqual(tries, [0]); // trop tôt pour réessayer
  for (let i = 0; i < 2; i++) { x.w.now += MIN; await x.e.tick(); await flush(); }
  assert.deepEqual(tries, [0, 1, 2]);
  assert.equal(x.e.state.positions[M], undefined);
});

test("moteur réel : arrêt d'urgence pendant un achat, la position est vendue ensuite", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const x = live({ buy: async () => { await gate; x.w.held = 100n; return { raw: 100n, costSol: 0.1 }; } });
  await x.trade(A); const p = x.trade(B); await flush();
  await x.trade(A, "N".repeat(40)); await x.trade(B, "N".repeat(40)); // l'achat en cours occupe la seule place
  await x.e.panic(); release(); await p;
  assert.deepEqual(Object.keys(x.e.state.positions), [M]);
  await x.e.tick(); await flush();
  assert.equal(x.e.state.positions[M], undefined);
});

test("moteur réel : achat au résultat inconnu, retrouvé ou abandonné d'après le solde", async () => {
  for (const landed of [true, false]) {
    const x = live({ buy: async () => { if (landed) x.w.held = 100_000_000n; throw new UncertainError("inconnu"); } });
    await x.open();
    assert.ok(x.e.state.pendingBuys![M]);
    await x.e.tick();
    assert.ok(x.e.state.pendingBuys![M]); // trop tôt pour conclure
    x.w.now += 5 * MIN; await x.e.tick(); await flush();
    assert.equal(x.e.state.pendingBuys![M], undefined);
    assert.equal(x.e.state.positions[M]?.initialRaw, landed ? "100000000" : undefined);
  }
});

test("moteur réel : au redémarrage, s'aligne sur le wallet et n'invente pas de gain", async () => {
  const x = live(); await x.open();
  x.w.now += 5 * MIN; x.w.held = 0n; x.w.sol = 3; // vendu à la main, puis dépôt
  await x.e.recover();
  assert.equal(x.e.state.positions[M], undefined);
  assert.equal(x.e.state.cashSol, 3);
  assert.ok(Math.abs(x.e.equity() - x.e.state.startingSol) < 0.01);
});

test("moteur réel : la fermeture attend la transaction en cours et bloque les achats", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const x = live({ buy: async () => { await gate; return { raw: 1n, costSol: 0.1 }; } });
  await x.trade(A); void x.trade(B); await flush();
  let closed = false; const c = x.e.close().then(() => { closed = true; });
  await flush(); assert.equal(closed, false);
  release(); await c; assert.ok(x.e.state.positions[M]);
});

test("notReady : exige 100 trades, 14 jours et un gain sans les 3 meilleurs", () => {
  const make = (n: number, pnl: (i: number) => number) => Array.from({ length: n }, (_, i) => ({ type: "close", at: i * 6 * 3_600_000, pnlSol: pnl(i) }));
  assert.deepEqual(notReady(make(120, () => 0.01)), []);
  assert.equal(notReady([]).length, 3);
  assert.match(notReady(make(120, (i) => (i < 3 ? 5 : -0.01)))[0]!, /3 meilleurs/);
});

test("moteur réel : un dépôt est compté sans devenir un gain, jamais pendant un trade", async () => {
  const x = live();
  x.w.sol = 1.5; assert.ok(Math.abs(await x.e.findDeposit() - 0.5) < 1e-9);
  assert.deepEqual([x.e.state.cashSol, x.e.state.startingSol, x.e.state.day.startEquity], [1.5, 1.5, 1.5]);
  assert.equal(await x.e.findDeposit(), 0);
  assert.throws(() => x.e.addFunds(1), /envoie des SOL/); const set = (stake: number, dailyLoss = 0.1) => x.e.setMoney({ stake, dailyLoss, stopLossPct: 20, takeProfits: [50, 100, 300], protectAfterPct: 25 });
  assert.throws(() => set(5), /activation/); assert.throws(() => set(0.05, 5), /activation/); set(0.05); assert.equal(x.e.settings().stake, 0.05); x.e.setAuto();
  await x.open(); await assert.rejects(x.e.findDeposit(), /trade en cours/);
  const state = newState(1, Date.UTC(2026, 0, 1, 12)); state.money = { stake: 50, dailyLoss: 50 };
  const y = live({}, state); await y.open();
  assert.ok(y.e.state.positions[M]!.costSol < 0.11, "jamais plus que la limite de l'activation");
});
