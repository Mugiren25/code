import assert from "node:assert/strict";
import { mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ConfigSchema } from "../src/config.ts";
import { summarize } from "../src/report.ts";
import { evaluateSafety, getSafetyFacts, type SafetyFacts } from "../src/safety.ts";
import { parseTrades, RpcError, WalletWatcher, WSOL, type Tx, Rpc } from "../src/solana.ts";
import { newState, Store } from "../src/store.ts";
import { parseCommand } from "../src/telegram.ts";
import type { WalletTrade } from "../src/types.ts";

const W = "W".repeat(40), M = "M".repeat(40), N = "N".repeat(40);
const bal = (mint: string, amount: string, owner = W) => ({ accountIndex: 1, mint, owner, uiTokenAmount: { amount, decimals: mint === WSOL ? 9 : 6 } });
const tx = (lamports: [number, number], pre: any[], post: any[], err: unknown = null): Tx => ({
  blockTime: 1000,
  meta: { err, fee: 5000, preBalances: [lamports[0]], postBalances: [lamports[1]], preTokenBalances: pre, postTokenBalances: post },
  transaction: { signatures: ["sig"], message: { accountKeys: [{ pubkey: W }] } },
});
const sides = (t: Tx) => parseTrades(t, W).map((x) => [x.side, x.mint, x.fraction]);

test("lecture des transactions", () => {
  assert.deepEqual(sides(tx([2e9, 1e9], [], [bal(M, "500")])), [["buy", M, 1]]);
  assert.deepEqual(sides(tx([1e9, 2e9], [bal(M, "400")], [bal(M, "100")])), [["sell", M, 0.75]]);
  assert.deepEqual(sides(tx([1e9, 1e9 - 5000], [bal(WSOL, "1000000000")], [bal(WSOL, "0"), bal(M, "5")])), [["buy", M, 1]], "payé en WSOL");
  assert.deepEqual(sides(tx([1e9, 1e9 - 5000], [bal(M, "5")], [bal(N, "7")])), [["sell", M, 1], ["buy", N, 1]], "token contre token");
  assert.deepEqual(sides(tx([1e9, 1e9 - 2_044_280], [], [bal(M, "5")])), [], "airdrop ou loyer de compte");
  assert.deepEqual(sides(tx([1e9, 1e9 + 2_039_280 - 5000], [bal(M, "5")], [])), [], "transfert avec fermeture de compte");
  assert.deepEqual(sides(tx([2e9, 1e9], [], [bal(M, "5")], { x: 1 })), [], "transaction échouée");
  assert.deepEqual(sides(tx([2e9, 1e9], [], [bal(M, "5", "autre")])), [], "autre propriétaire");
});

test("suivi : ne rejoue pas l'historique, garde l'ordre, attend une transaction absente", async () => {
  const now = Math.floor(Date.now() / 1000);
  let sigs = [{ signature: "s0", err: null, blockTime: now }], absent = true;
  const fetched: string[] = [];
  const seen = () => [...fetched] as string[];
  const rpc = { call: async (m: string, p: any[]) => {
    if (m === "getSignaturesForAddress") return structuredClone(sigs);
    fetched.push(p[0]);
    if (p[0] === "s2" && absent) return null;
    return { ...tx([2e9, 1e9], [], [bal(M, "5")]), transaction: { signatures: [p[0]], message: { accountKeys: [{ pubkey: W }] } } };
  } };
  const w = new WalletWatcher(rpc, 600_000), cursors: Record<string, string> = {}, got: WalletTrade[] = [];
  const poll = () => w.poll(W, cursors, (t) => got.push(t));
  await poll();
  assert.equal(cursors[W], "s0"); assert.equal(seen().length, 0);
  sigs = [{ signature: "s2", err: null, blockTime: now }, { signature: "s1", err: null, blockTime: now }, { signature: "vieux", err: null, blockTime: now - 9999 }];
  await poll();
  assert.deepEqual(got.map((t) => t.signature), ["s1"]); assert.equal(cursors[W], "s1");
  sigs = sigs.slice(0, 1); absent = false; await poll();
  assert.deepEqual(got.map((t) => t.signature), ["s1", "s2"]);
  assert.ok(!seen().includes("vieux"));
});

test("suivi : une transaction refusée par le RPC ne bloque pas le wallet, une panne réseau si", async () => {
  const sigs = [{ signature: "s1", err: null, blockTime: null }];
  let error: Error = new RpcError("version");
  const w = new WalletWatcher({ call: async (m) => { if (m === "getTransaction") throw error; return structuredClone(sigs); } }, 600_000);
  const cursors: Record<string, string> = { [W]: "s0" }, poll = () => w.poll(W, cursors, () => {});
  for (let i = 0; i < 4; i++) await poll();
  assert.equal(cursors[W], "s0");
  await poll(); assert.equal(cursors[W], "s1");
  cursors[W] = "s0"; error = new Error("réseau");
  for (let i = 0; i < 6; i++) await assert.rejects(poll());
  assert.equal(cursors[W], "s0");
});

const cfg = ConfigSchema.parse({ wallets: [{ address: W, label: "w" }], entry: { minWallets: 1 } });
const good: SafetyFacts = { liquidityUsd: 5e4, mintAuthority: null, freezeAuthority: null, extensions: ["tokenMetadata"], supply: 1000n, holders: [{ owner: "a", amount: 50n }] };

test("sécurité : accepte un token sain, refuse chaque défaut", () => {
  assert.deepEqual(evaluateSafety(good, cfg.safety), []);
  const bad: Partial<SafetyFacts>[] = [
    { liquidityUsd: null }, { liquidityUsd: 10 }, { mintAuthority: "x" }, { freezeAuthority: "x" },
    { extensions: ["permanentDelegate"] }, { extensions: ["inconnue"] }, { holders: [] }, { supply: 0n },
    { holders: [{ owner: "a", amount: 101n }] }, { holders: ["a", "b", "c", "d"].map((owner) => ({ owner, amount: 90n })) },
  ];
  for (const b of bad) assert.equal(evaluateSafety({ ...good, ...b }, cfg.safety).length, 1, JSON.stringify(b, (_k, v) => typeof v === "bigint" ? String(v) : v));
});

test("sécurité : exclut la pool, regroupe par propriétaire, échoue si un compte manque", async () => {
  const acc = (owner: string) => ({ data: { parsed: { info: { owner } } } });
  let owners: any[] = [acc("POOL"), acc("x"), acc("x")];
  const rpc = { call: async (m: string) => m === "getAccountInfo"
    ? { value: { data: { parsed: { type: "mint", info: { mintAuthority: null, freezeAuthority: null, supply: "1000" } } } } }
    : m === "getTokenLargestAccounts" ? { value: ["900", "60", "10"].map((amount, i) => ({ address: `t${i}`, amount })) } : { value: owners } };
  const pair = { address: "POOL", name: "", symbol: "", liquidityUsd: 1, fdvUsd: null, volume24hUsd: null, createdAt: null, links: [] };
  assert.deepEqual((await getSafetyFacts(rpc, M, [pair])).holders, [{ owner: "x", amount: 70n }]);
  owners = [acc("POOL"), null, acc("x")];
  await assert.rejects(getSafetyFacts(rpc, M, [pair]));
});

test("config : refuse les incohérences et l'exemple non rempli", () => {
  const w = [{ address: W, label: "w" }];
  assert.equal(ConfigSchema.safeParse({ wallets: w }).success, false, "2 wallets requis, 1 fourni");
  assert.equal(ConfigSchema.safeParse({ wallets: [{ address: "REMPLACE_PAR_UNE_ADRESSE_SOLANA", label: "x" }], entry: { minWallets: 1 } }).success, false);
  assert.equal(ConfigSchema.safeParse({ wallets: w, entry: { minWallets: 1, positonSol: 1 } }).success, false, "faute de frappe");
  assert.equal(ConfigSchema.safeParse({ wallets: w, entry: { minWallets: 1 }, exit: { takeProfits: [{ gainPct: 10, sellPct: 60 }, { gainPct: 20, sellPct: 60 }] } }).success, false);
});

test("état : relu à l'identique, erreur claire si corrompu", () => {
  const dir = mkdtempSync(join(tmpdir(), "bot-")), s = new Store(dir), st = newState(10, 0);
  assert.equal(s.load(), null);
  s.save(st); assert.deepEqual(s.load(), st);
  writeFileSync(join(dir, "state.json"), "{");
  assert.throws(() => s.load(), /illisible/);
});

test("verrou : refuse un bot actif, ignore un verrou abandonné", () => {
  const dir = mkdtempSync(join(tmpdir(), "bot-")), p = join(dir, "bot.lock"), s = new Store(dir);
  writeFileSync(p, String(process.ppid));
  assert.throws(() => s.lock(), /tourne déjà/);
  utimesSync(p, new Date(0), new Date(0));
  s.lock()();
});

test("Telegram : seul le chat configuré, pas de vieux messages", () => {
  const m = (text: string, id = 7, date = 100) => parseCommand({ text, chat: { id }, date }, "7", 50_000);
  assert.equal(m("/panic"), "panic"); assert.equal(m("/status@mon_bot"), "status");
  assert.equal(m("/panic", 8), null); assert.equal(m("/panic", 7, 10), null); assert.equal(m("panic"), null);
});

test("rapport", () => {
  assert.match(summarize([]), /Aucun trade/);
  const r = summarize([1, -0.5, -0.2].map((pnlSol) => ({ type: "close", pnlSol })));
  assert.match(r, /\+0\.3000/); assert.match(r, /sans le meilleur trade : -0\.7000/); assert.match(r, /baisse : -0\.7000/);
});

test("RPC : réessaie une surcharge passagère, pas une vraie erreur", async (t) => {
  const replies = ["account index service overloaded, please try again", "Too many requests", null, "Invalid param"];
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    const m = replies[calls++];
    return new Response(JSON.stringify(m ? { error: { message: m } } : { result: 7 }));
  });
  const rpc = new Rpc("https://x.test", 1);
  assert.equal(await rpc.call("a", []), 7);
  await assert.rejects(rpc.call("a", []), /Invalid param/);
  assert.equal(calls, 4);
});
