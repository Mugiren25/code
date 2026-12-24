import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ConfigSchema } from "../src/config.ts";
import { parseSolana, readEvery, TrackedList } from "../src/tracked.ts";
import { base58Encode } from "../src/wallet.ts";

const addr = (n: number) => base58Encode(new Uint8Array(32).fill(n)), A = addr(1), B = addr(2), C = addr(3), SYSTEM = "1".repeat(32);
const make = () => ConfigSchema.parse({ wallets: [{ address: A, label: "a" }, { address: B, label: "b" }] });
const rpc = (owner: string | null = SYSTEM) => ({ call: async (_m: string, p: unknown[]) => ({ value: (p[0] as string[]).map(() => (owner ? { owner } : null)) }) });

test("lecture d'une liste de wallets Solana", () => {
  assert.deepEqual(parseSolana(`${C} Mon pote\n\n${A}\n${C} double`), [{ address: C, label: "Mon pote" }, { address: A, label: A.slice(0, 6) }]);
  assert.deepEqual(parseSolana(JSON.stringify([{ trackedWalletAddress: C, name: "x" }, { address: "0x" + "a".repeat(40) }])), [{ address: C, label: "x" }]);
  const secret = base58Encode(new Uint8Array(64).fill(9));
  assert.throws(() => parseSolana(secret), (e: Error) => /clé privée/.test(e.message) && !e.message.includes(secret));
  assert.throws(() => parseSolana("0x" + "a".repeat(40)), /Ethereum/); assert.throws(() => parseSolana("bonjour"), /Pas d'adresse/); assert.throws(() => parseSolana(" "), /au moins une/); assert.throws(() => parseSolana("["), /abîmé/);
});

test("ajouter, enlever, et retrouver la liste au redémarrage", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "w-")), "wallets.json"), cfg = make(), t = new TrackedList(cfg, path); let n = 0; t.onChange = () => { n++; };
  assert.deepEqual(await t.add(`${C} a\n${A}`, rpc()), { count: 3, added: 1 });
  assert.deepEqual(cfg.wallets.map((w) => w.label), ["a", "b", "a 2"], "deux wallets n'ont jamais le même nom");
  await assert.rejects(t.add(C, rpc()), /déjà/); await assert.rejects(t.add(addr(4), rpc("Token")), /pas un wallet/); await assert.rejects(t.add(addr(4), rpc(), addr(4)), /wallet du bot/);
  await assert.rejects(t.add(Array.from({ length: 58 }, (_, i) => addr(i + 10)).join("\n"), rpc()), /57 place/);
  await t.add(addr(4), { call: async () => { throw new Error("panne"); } }); await t.add(addr(5), rpc(null));
  await t.agree("3"); await assert.rejects(t.agree("9"), /entre 1 et 5/); await assert.rejects(t.agree("1.5"), /entier/);
  await assert.rejects(t.remove(C, new Set([C])), /trade ouvert/); await t.remove(C, new Set()); await t.remove(A, new Set()); await assert.rejects(t.remove(B, new Set()), /au moins 3/);
  assert.equal(n, 6);
  const again = make(); new TrackedList(again, path); assert.deepEqual([again.wallets, again.entry.minWallets], [cfg.wallets, 3]);
  writeFileSync(path, "{"); assert.throws(() => new TrackedList(make(), path), /illisible/);
});

test("lectures de contrôle : espacées quand il y a plus de wallets", () => {
  assert.deepEqual([readEvery(5, true, 5), readEvery(20, true, 5), readEvery(60, true, 5)], [60, 200, 300]);
  assert.deepEqual([readEvery(20, false, 5), readEvery(60, false, 5)], [5, 15]);
});

test("retrait livré avec une mise à jour : une seule fois, et jamais pendant un trade ouvert", async () => {
  const dir = mkdtempSync(join(tmpdir(), "w-")), file = join(dir, "r.json"), cfg = make(); cfg.entry.minWallets = 1;
  const t = new TrackedList(cfg, join(dir, "wallets.json")); assert.deepEqual(await t.retire(new Set(), file), []);
  writeFileSync(file, JSON.stringify([A, C]));
  assert.deepEqual(await t.retire(new Set([A]), file), []); assert.equal(cfg.wallets.length, 2);
  assert.deepEqual(await t.retire(new Set(), file), ["a"]); assert.deepEqual(cfg.wallets.map((w) => w.address), [B]);
  assert.deepEqual(await t.retire(new Set(), file), []);
});
