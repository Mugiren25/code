import assert from "node:assert/strict";
import { test } from "node:test";
import { ConfigSchema } from "../src/config.ts";
import { Engine } from "../src/engine.ts";
import type { Answers } from "../src/questions.ts";
import { parseRug, rugProblems, rugText } from "../src/rugcheck.ts";
import { newState } from "../src/store.ts";

const cfg = ConfigSchema.parse({ wallets: [{ address: "7ncwurprmAeGbJ2kHBRRYZ1KooNtQLtkxGfX9kbGgD5k", label: "w" }], entry: { minWallets: 1 } }).rugcheck;
const raw = (o: object = {}) => ({ mint: "M", score_normalised: 1, rugged: false, risks: [], token: { supply: 1000 }, insiderNetworks: [{ currentHolding: 100, activeAccounts: 3 }, { currentHolding: 76 }], markets: [{ lp: { quoteUSD: 1, lpLockedPct: 0 } }, { lp: { quoteUSD: 900, lpLockedPct: 75.8 } }], ...o });
const why = (o: object) => rugProblems(parseRug(raw(o), "M"), cfg).join(" ; ");

test("RugCheck : lit les pourcentages et accepte un token sans piège", () => {
  assert.equal(why({}), ""); assert.equal(rugText(parseRug(raw(), "M")), "RugCheck 1/100 de risque, wallets liés 18 %, liquidité bloquée 76 %.");
  assert.equal(why({ risks: [{ name: "Copycat token", level: "warn" }], score_normalised: 39 }), "");
});
test("RugCheck : refuse une note élevée, un piège grave ou un rug connu", () => {
  assert.match(why({ score_normalised: 40 }), /^RugCheck 40\/100 de risque$/);
  assert.match(why({ risks: [{ name: "Creator history of rugged tokens", level: "danger" }] }), /déjà fait des rugs/);
  assert.match(why({ risks: [{ name: "Nouveau piège", level: "danger" }] }), /Nouveau piège/); assert.match(why({ rugged: true }), /marqué comme rug/);
});
test("RugCheck : réponse incomplète ou incohérente", () => {
  assert.throws(() => parseRug({ mint: "M" }, "M")); assert.throws(() => parseRug(raw(), "autre"), /autre token/);
  const r = parseRug({ mint: "M", score_normalised: 5, risks: null, insiderNetworks: null, markets: null, token: null }, "M"); assert.deepEqual([r.insidersPct, r.lockedPct, r.dangers], [null, null, []]);
  assert.equal(parseRug(raw({ insiderNetworks: [{ currentHolding: 4240 }] }), "M").insidersPct, null, "plus de 100 % : pas fiable");
});

test("le bot demande l'avis de RugCheck avant d'acheter, et n'achète pas sans réponse", async () => {
  const W = "7ncwurprmAeGbJ2kHBRRYZ1KooNtQLtkxGfX9kbGgD5k";
  const run = async (askRug: () => Promise<Answers>, enabled = true) => {
    const c = ConfigSchema.parse({ wallets: [{ address: W, label: "w" }], entry: { minWallets: 1 }, rugcheck: { enabled } }), journal: any[] = [];
    const e = new Engine(c, newState(10, 0), {
      getPairs: async () => [{ address: "p", name: "N", symbol: "N", liquidityUsd: 1e5, fdvUsd: 1e6, volume24hUsd: 1, createdAt: 0, change5m: 0, links: [] }],
      checkSafety: async () => [], askRug, narrative: null, quoteBuy: async (_m, s) => BigInt(Math.round(s * 1e9)), quoteSell: async (_m, r) => Number(r) / 1e9,
      save() {}, journal: (x) => journal.push(x), notify() {}, log() {}, now: () => 0,
    });
    await e.onTrade({ side: "buy", wallet: W, mint: "M", signature: "s", at: 0, fraction: 1 });
    return e.state.positions.M?.reason ?? journal.at(-1)?.why;
  };
  assert.match(await run(async () => ({ problems: [], text: "RugCheck 1/100." })), /ont acheté[.] RugCheck 1/);
  assert.match(await run(async () => ({ problems: ["RugCheck 71/100 de risque"], text: "" })), /^RugCheck 71/);
  assert.match(await run(async () => { throw new Error("RugCheck : HTTP 500"); }), /vérification impossible : RugCheck/);
  assert.match(await run(async () => { throw new Error("non"); }, false), /ont acheté/);
});
