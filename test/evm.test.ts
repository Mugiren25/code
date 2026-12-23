import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ChainBot, parseWallets } from "../src/chainbot.ts";
import { ConfigSchema } from "../src/config.ts";
import { CHAINS, EvmWatcher, impact, judgeToken, readSwap, type Security } from "../src/evm.ts";
import { SUGGESTED } from "../src/suggested.ts";
import type { WalletTrade } from "../src/types.ts";

const ETH = CHAINS[0]!, W = "0x" + "a1".repeat(20), POOL = "0x" + "b2".repeat(20), MEME = "0x" + "c3".repeat(20), ROUTER = "0x" + "d4".repeat(20), BOTNET = "0x" + "e5".repeat(20);
const T = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef", pad = (a: string) => "0x" + a.slice(2).padStart(64, "0");
const move = (token: string, from: string, to: string, n: bigint) => ({ address: token, topics: [T, pad(from), pad(to)], data: "0x" + n.toString(16).padStart(64, "0") });
const quotes = new Set([ETH.weth, ...ETH.quotes]);
const read = (from: string, to: string, value: string, ...logs: ReturnType<typeof move>[]) => readSwap(W, { from, to, value }, logs, quotes).map((s) => `${s.side} ${s.token === MEME ? "MEME" : s.token} ${s.amount}`);

test("réseaux 0x : achats et ventes reconnus, faux tokens et simples envois ignorés", () => {
  assert.deepEqual(read(W, ROUTER, "0x10", move(MEME, POOL, W, 5n)), ["buy MEME 5"]);
  assert.deepEqual(read(W, ROUTER, "0x0", move(ETH.weth, W, POOL, 1n), move(MEME, POOL, W, 5n)), ["buy MEME 5"]);
  assert.deepEqual(read(W, ROUTER, "0x0", move(MEME, W, POOL, 5n)), ["sell MEME 5"]);
  assert.deepEqual(read(BOTNET, ROUTER, "0x0", move(ETH.weth, W, POOL, 1n), move(MEME, POOL, W, 5n)), ["buy MEME 5"], "transaction envoyée par un intermédiaire");
  assert.deepEqual(read(BOTNET, ROUTER, "0x10", move(MEME, POOL, W, 5n)), [], "token offert par un inconnu");
  assert.deepEqual(read(BOTNET, MEME, "0x0", move(MEME, W, POOL, 5n)), [], "fausse sortie");
  assert.deepEqual(read(W, ROUTER, "0x0", move(MEME, POOL, W, 5n)), [], "airdrop réclamé");
  assert.deepEqual(read(W, MEME, "0x0", move(MEME, W, POOL, 5n)), [], "simple envoi");
  assert.deepEqual(read(W, ROUTER, "0x5", move(MEME, W, POOL, 5n)), [], "ajout de liquidité");
  assert.deepEqual(read(W, ROUTER, "0x0", move(ETH.quotes[0]!, W, POOL, 5n), move(ETH.weth, POOL, W, 1n)), [], "échange de monnaies");
  assert.deepEqual(readSwap(W, { from: W, to: ROUTER, value: "0x1" }, [{ ...move(MEME, POOL, W, 5n), topics: [T, pad(POOL), pad(W), "0x1"] }], quotes), [], "NFT");
});

test("réseaux 0x : lit les blocs une fois, reprend après une panne, ne trade pas le passé", async () => {
  let head = 100, broken = false; const ranges: string[] = [];
  const log = { ...move(MEME, W, POOL, 25n), transactionHash: "0x01", blockNumber: "0x65", logIndex: "0x0" };
  const rpc = { call: async (m: string, p: any[]) => {
    if (m === "eth_blockNumber") return "0x" + head.toString(16);
    if (m === "eth_getLogs") { if (broken) throw new Error("panne"); ranges.push(`${Number(p[0].fromBlock)}-${Number(p[0].toBlock)}`); return p[0].topics[1] && head >= 101 ? [log] : []; }
    if (m === "eth_getTransactionByHash") return { from: W, to: ROUTER, value: "0x0" };
    if (m === "eth_getBlockByNumber") return { timestamp: "0x64" };
    return "0x" + (75n).toString(16).padStart(64, "0"); // solde restant
  } };
  const w = new EvmWatcher(rpc, { ...ETH, overlap: 3, step: 3 }), cursors: Record<string, string> = {}, seen: WalletTrade[] = [], poll = () => w.poll([W], cursors, (t) => seen.push(t));
  await poll(); assert.equal(cursors.block, "100"); assert.equal(ranges.length, 0);
  head = 102; broken = true; await assert.rejects(poll()); assert.equal(cursors.block, "100");
  broken = false; await poll(); await poll();
  assert.deepEqual(ranges.slice(0, 4), ["98-100", "98-100", "101-102", "101-102"]); assert.equal(seen.length, 1);
  assert.deepEqual([seen[0]!.side, seen[0]!.mint, seen[0]!.fraction, seen[0]!.at], ["sell", MEME, 0.25, 100_000]);
});

test("réseaux 0x : sécurité, ce qui est inconnu ou piégé est refusé", () => {
  const cfg = ConfigSchema.parse({ wallets: ["A", "B"].map((c) => ({ address: c.repeat(40), label: c })) }).safety;
  const ok: Security = { is_open_source: "1", is_honeypot: "0", buy_tax: "0", sell_tax: "0.01", holders: [{ address: POOL, percent: 0.6, is_contract: 1 }, { address: W, percent: 0.02, is_contract: 0 }] };
  assert.deepEqual(judgeToken(ok, 50_000, cfg), []);
  const why = (s: Partial<Security>, liq: number | null = 50_000) => judgeToken({ ...ok, ...s }, liq, cfg).join();
  assert.match(why({ is_honeypot: "1" }), /honeypot/); assert.match(why({ is_honeypot: undefined }), /impossible à vérifier/);
  assert.match(why({ sell_tax: "0.3" }), /taxe trop forte \(30%\)/); assert.match(why({ sell_tax: "" }), /taxe inconnue/);
  assert.match(why({ is_mintable: "1" }), /créer des tokens/); assert.match(why({ holders: [] }), /répartition/);
  assert.match(why({ holders: [{ address: W, percent: 0.4, is_contract: 0 }] }), /40\.0%/); assert.match(why({}, 100), /liquidité/); assert.match(why({}, null), /inconnue/);
  assert.equal(impact(1000, 1000), 0.5);
});

test("réseaux 0x : liste de wallets collée ligne par ligne ou depuis Axiom", () => {
  const A = "0x" + "Ab".repeat(20), a = A.toLowerCase();
  assert.deepEqual(parseWallets(`${A} - Paul\n\n${a}\n${POOL}`), [{ address: a, label: "Paul" }, { address: POOL, label: "0xb2b2" }]);
  assert.deepEqual(parseWallets(JSON.stringify([{ trackedWalletAddress: A, name: "Marie" }, { trackedWalletAddress: "7".repeat(40), name: "sol" }])), [{ address: a, label: "Marie" }]);
  assert.deepEqual(parseWallets(" "), []);
  assert.throws(() => parseWallets("0x123 Paul"), /42 caractères/); assert.throws(() => parseWallets("7ncwur"), /Pas d'adresse 0x/); assert.throws(() => parseWallets("[{"), /coupé/);
});

test("réseaux 0x : rien ne trade avant le bouton, et la liste survit au redémarrage", async () => {
  const base = ConfigSchema.parse({ wallets: ["A", "B"].map((c) => ({ address: c.repeat(40), label: c })) }), dir = mkdtempSync(join(tmpdir(), "bot-")), make = () => new ChainBot(ETH, { base, dir, narrative: null });
  let bot = make();
  assert.equal(bot.engine.state.paused, true); assert.throws(() => bot.activate(), /liste de wallets/);
  assert.throws(() => bot.setWallets(JSON.stringify({ text: W, minWallets: "2" })), /contient 1/);
  bot.setWallets(JSON.stringify({ text: `${W} Paul`, minWallets: "1" }));
  assert.equal(bot.engine.state.paused, true, "enregistrer la liste n'active rien"); bot.activate();
  assert.equal(bot.engine.state.paused, false); assert.equal(base.wallets.length, 2);
  bot = make();
  const s = bot.snapshot(); assert.deepEqual([s.wallets, s.minWallets, s.chain.unit, s.paused, s.real, s.evm.wallets[0]!.label], [1, 1, "ETH", false, false, "Paul"]);
  bot.setWallets(JSON.stringify({ text: "", minWallets: 2 })); assert.equal(bot.engine.state.paused, true);
  writeFileSync(join(dir, "wallets.json"), "{"); assert.equal(make().snapshot().wallets, 0);
});

test("réseaux 0x : les wallets proposés sont tous valides et différents", () => {
  for (const l of Object.values(SUGGESTED)) assert.equal(parseWallets(l.map((w) => `${w.address} ${w.label}`).join("\n")).length, l.length);
});
