import assert from "node:assert/strict";
import { test } from "node:test";
import { ConfigSchema } from "../src/config.ts";
import { Engine } from "../src/engine.ts";
import { askCopies, askPrice, gather, type Found } from "../src/questions.ts";
import { newState } from "../src/store.ts";
import type { Pair } from "../src/types.ts";

const cfg = ConfigSchema.parse({ wallets: ["A", "B"].map((c) => ({ address: c.repeat(40), label: c })) }), q = cfg.questions;
const pair: Pair = { address: "P", name: "Miaou le chat", symbol: "MIAOU", liquidityUsd: 5e4, fdvUsd: 1e5, volume24hUsd: 1, createdAt: 100, links: [] };
const coin = (id: string, o: Partial<Found> = {}): Found => ({ id, name: "autre", symbol: "MIAOU", mcap: 5e4, liquidity: 2e4, createdAt: 200, verified: false, ...o });
const ask = (...f: Found[]) => askCopies("moi", pair, f, q, 15000).problems.join(" ; ");

test("questions 1 et 3 : copies, créateur en série, meilleure version", () => {
  assert.equal(ask(), ""); assert.equal(ask(coin("x"), coin("moi", { devMints: 2, createdAt: 100 })), "");
  const old = (n: number) => Array.from({ length: n }, (_, i) => coin(`o${i}`, { createdAt: 50 }));
  assert.equal(ask(...old(9)), ""); assert.match(ask(...old(10)), /au moins 10 fois/);
  assert.equal(ask(...Array.from({ length: 30 }, (_, i) => coin(`n${i}`))), "", "des copies plus récentes ne disent rien contre l'original");
  assert.match(ask(coin("moi", { devMints: 20 })), /lancé 20 tokens/);
  assert.equal(ask(coin("moi", { devMints: 200_000 })), "", "compte d'une plateforme");
  assert.match(ask(coin("gros", { mcap: 2e6 })), /plus gros, 2\.0 M\$/); assert.equal(ask(coin("faux", { mcap: 2e9, liquidity: 10 })), "", "sans liquidité, la capitalisation est fausse");
  assert.equal(ask(coin("moi", { mcap: 5e6 }), coin("gros", { mcap: 2e6 })), "", "la plus haute des deux sources compte");
  assert.match(ask(coin("t", { symbol: "MIAUO", name: "miaou le chat", mcap: 2e5 })), /MIAUO/);
  assert.equal(ask(coin("v", { verified: true })), "", "un homonyme vérifié sans rapport"); assert.match(ask(coin("v", { verified: true, name: pair.name })), /est vérifié/);
  assert.equal(ask(coin("moi", { verified: true, devMints: 50 }), coin("gros", { mcap: 2e6 })), "");
});

test("question 2 : le prix fixé au départ est respecté", () => {
  assert.deepEqual(askPrice(pair, null, q), []); assert.deepEqual(askPrice(pair, 8e4, q), []); assert.match(askPrice(pair, 7e4, q)[0]!, /\+43%/);
  assert.match(askPrice({ ...pair, change5m: 80 }, null, q)[0]!, /bougie/); assert.deepEqual(askPrice({ ...pair, change5m: 50 }, null, q), []);
});

test("recherche de copies : une source suffit, zéro bloque", async () => {
  const no = () => Promise.reject(new Error("x"));
  assert.equal((await gather([no(), Promise.resolve([coin("a")])])).length, 1); await assert.rejects(gather([no(), no()]), /impossible/);
});

test("le bot pose les questions avant d'acheter", async () => {
  const run = async (second: number, problems: string[] = [], enabled = true) => {
    let fdv = 1e5; const journal: any[] = [], c = structuredClone(cfg); c.questions.enabled = enabled;
    const e = new Engine(c, newState(10, 0), {
      getPairs: async () => [{ ...pair, fdvUsd: fdv }], checkSafety: async () => [], askCopies: async () => ({ problems, text: "2 copies." }), narrative: null,
      quoteBuy: async (_m, s) => BigInt(Math.round(s * 1e9)), quoteSell: async (_m, r) => Number(r) / 1e9, save() {}, journal: (x) => journal.push(x), notify() {}, log() {}, now: () => 0,
    });
    const buy = (w: string) => e.onTrade({ side: "buy", wallet: w.repeat(40), mint: "moi", signature: "s", at: 0, fraction: 1 });
    await buy("A"); await new Promise(setImmediate); fdv = second; await buy("B");
    return e.state.positions.moi?.reason ?? journal.at(-1)?.why;
  };
  assert.match(await run(1.1e5), /2 copies\./); assert.match(await run(1.5e5), /trop cher : \+50%/); assert.match(await run(1e5, ["déjà fait"]), /déjà fait/); assert.match(await run(1.5e5, ["x"], false), /ont acheté/);
});
