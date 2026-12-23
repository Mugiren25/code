import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadReal } from "../src/real.ts";
import { Store } from "../src/store.ts";
import { RealSetup } from "../src/switch.ts";
import { base58Encode } from "../src/wallet.ts";

const key = () => {
  const { privateKey } = generateKeyPairSync("ed25519"), j = privateKey.export({ format: "jwk" });
  return base58Encode(Buffer.concat([Buffer.from(j.d!, "base64url"), Buffer.from(j.x!, "base64url")]));
};
const setup = (over: { sol?: number; tracked?: string[]; good?: boolean } = {}) => {
  const dir = join(mkdtempSync(join(tmpdir(), "reel-")), "data-live");
  const entries = over.good ? Array.from({ length: 100 }, (_, i) => ({ type: "close", at: i * 14_400_000, pnlSol: 0.01 })) : [];
  return { dir, s: new RealSetup({ dir, tracked: over.tracked ?? [], entries: () => entries, rpc: { call: async () => ({ value: (over.sol ?? 0.5) * 1e9 }) } }) };
};
const form = (secret: string, over: object = {}) => JSON.stringify({ secret, positionSol: 0.05, maxPositions: 1, maxDailyLossSol: 0.1, confirm: "ARGENT REEL", anyway: "", ...over });

test("argent réel depuis la page : activé seulement si tout est confirmé", async () => {
  const k = key(), { s, dir } = setup();
  assert.equal(s.status.active, false);
  await assert.rejects(s.activate(form(k)), /JE CONTINUE QUAND MEME/);
  await assert.rejects(s.activate(form(k, { anyway: "JE CONTINUE QUAND MEME", confirm: "oui" })), /ARGENT REEL/);
  await assert.rejects(s.activate(form(k, { positionSol: 5 })), /Réglages/);
  assert.equal(existsSync(join(dir, "wallet.key")), false);
  const on = await s.activate(form(k, { anyway: "JE CONTINUE QUAND MEME" }));
  assert.equal(on.active, true);
  assert.equal(JSON.stringify(on).includes(k), false);
  assert.deepEqual([loadReal(dir).wallet.address, loadReal(dir).limits.positionSol], [on.address, 0.05]);
  await assert.rejects(s.activate(form(k, { anyway: "JE CONTINUE QUAND MEME" })), /déjà activé/);
  assert.equal((await s.remove()).active, false);
  assert.equal(existsSync(join(dir, "wallet.key")), false);
});

test("argent réel : bonne simulation, pas de phrase en plus ; mauvais wallet refusé", async () => {
  const k = key();
  assert.equal((await setup({ good: true }).s.activate(form(k))).active, true);
  await assert.rejects(setup({ good: true, sol: 5 }).s.activate(form(k)), /plus de 1 SOL/);
  await assert.rejects(setup({ good: true, sol: 0.01 }).s.activate(form(k)), /au moins 0\.07/);
  const { address } = await setup().s.look(k);
  await assert.rejects(setup({ good: true, tracked: [address] }).s.activate(form(k)), /wallets suivis/);
  await assert.rejects(setup().s.look("un deux trois quatre"), /phrase secrète/);
  await assert.rejects(setup().s.activate(`{"secret":"${k}`), (e: Error) => !e.message.includes(k.slice(0, 8)));
});

test("argent réel : la clé ne peut pas changer pendant que le bot réel tourne", async () => {
  const { s, dir } = setup({ good: true });
  const store = new Store(dir), unlock = store.lock();
  // Le verrou du même processus est réutilisable : on simule un autre programme vivant.
  unlock(); (await import("node:fs")).writeFileSync(join(dir, "bot.lock"), String(process.ppid));
  await assert.rejects(s.activate(form(key())), /tourne déjà/);
});
