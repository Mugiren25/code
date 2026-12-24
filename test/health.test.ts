import assert from "node:assert/strict";
import { test } from "node:test";
import { Rpc, RpcError } from "../src/solana.ts";

test("crédits RPC : prévient une fois, arrête d'insister, puis prévient du retour", async (t) => {
  let now = 1_000_000, calls = 0, reply = () => new Response(JSON.stringify({ result: 1 }));
  t.mock.method(globalThis, "fetch", async () => { calls++; return reply(); });
  t.mock.method(globalThis, "setTimeout", ((f: () => void) => { queueMicrotask(f); return 0; }) as never);
  const rpc = new Rpc("https://x.test", 1, () => now), seen: [string, number][] = []; rpc.onHealth = (h, ms) => seen.push([h, ms]);
  const fail = () => assert.rejects(rpc.call("a", [])), quota = () => new Response('{"error":{"code":-32429,"message":"max usage reached"}}', { status: 429 });
  await rpc.call("a", []); assert.deepEqual(seen, []);
  reply = () => new Response("rate limited", { status: 429 }); await fail(); assert.deepEqual(seen, [], "un excès de vitesse n'est pas une panne");
  reply = quota; await fail(); await fail(); assert.deepEqual(seen, [["quota", 0]]);
  const before = calls; for (let i = 0; i < 50; i++) await fail(); assert.equal(calls, before, "aucune requête inutile");
  now += 31_000; await fail(); assert.ok(calls > before); now += 31_000;
  reply = () => new Response(JSON.stringify({ result: 1 })); await rpc.call("a", []); assert.deepEqual(seen.at(-1), ["ok", 62_000]);
  reply = () => new Response(JSON.stringify({ error: { message: "max usage reached" } })); await fail(); assert.equal(rpc.health, "quota", "même annoncé dans une réponse normale");
});

test("panne : prévient après 5 minutes sans réponse, pas avant, et pas pour une requête refusée", async (t) => {
  let now = 1_000_000, mode = "down";
  t.mock.method(globalThis, "fetch", async () => { if (mode === "down") throw new Error("coupé"); return new Response(JSON.stringify({ error: { message: "Invalid param" } })); });
  const rpc = new Rpc("https://x.test", 1, () => now), seen: string[] = []; rpc.onHealth = (h) => seen.push(h);
  const fail = () => assert.rejects(rpc.call("a", []));
  await fail(); now += 299_000; await fail(); assert.deepEqual(seen, []); now += 2000; await fail(); await fail(); assert.deepEqual(seen, ["down"]);
  mode = "refus"; await assert.rejects(rpc.call("a", []), RpcError); assert.deepEqual(seen, ["down", "ok"]);
});
