import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { Script } from "node:vm";
import { ConfigSchema } from "../src/config.ts";
import { Engine, gainPct } from "../src/engine.ts";
import { newState } from "../src/store.ts";
import { allowed, Board, serve, stats, setFunds } from "../src/web.ts";

test("tableau de bord : seule la page locale peut commander le bot", async () => {
  const acts: string[] = [];
  const server = serve(0, () => ({ ok: 1 }), (a) => acts.push(a), () => {});
  await once(server, "listening");
  const { port, address } = server.address() as AddressInfo;
  assert.equal(address, "127.0.0.1");
  const call = (method: string, path: string, headers: Record<string, string>) => new Promise<number>((done) => {
    request({ port, host: "127.0.0.1", method, path, headers }, (r) => { r.resume(); done(r.statusCode!); }).end();
  });
  const host = `127.0.0.1:${port}`, origin = `http://${host}`;
  assert.equal(await call("GET", "/", { host }), 200);
  assert.equal(await call("GET", "/state", { host: "evil.com" }), 403);
  assert.equal(await call("POST", "/panic", { host }), 403);
  assert.equal(await call("POST", "/panic", { host, origin: "http://evil.com", "x-bot": "1" }), 403);
  assert.equal(await call("POST", "/autre", { host, origin, "x-bot": "1" }), 404);
  assert.deepEqual(acts, []);
  assert.equal(await call("POST", "/panic", { host, origin, "x-bot": "1" }), 200);
  assert.deepEqual(acts, ["panic"]);
  assert.equal(allowed({ method: "GET", headers: {} }, port), false);
  server.close(); server.closeAllConnections();
});

test("tableau de bord : bilan et activité des wallets viennent des vraies données", () => {
  assert.deepEqual(stats([]), { best: null, worst: null, avgWin: null, avgLoss: null, avg: null });
  assert.deepEqual(stats([3, -1, 1, -3]), { best: 3, worst: -3, avgWin: 2, avgLoss: -2, avg: 0 });
  const cfg = ConfigSchema.parse({ wallets: ["A", "B"].map((c) => ({ address: c.repeat(40), label: c })) });
  const board = new Board("absent"), engine = new Engine(cfg, newState(10, 0), {} as never);
  board.trade({ wallet: "A".repeat(40), side: "buy", at: 5 });
  board.trade({ wallet: "A".repeat(40), side: "sell", at: 3 });
  assert.deepEqual(board.snapshot(engine, cfg, false, true, false).walletList, [
    { address: cfg.wallets[0]!.address, label: "A", at: 5, buys: 1, sells: 1, score: null }, { address: cfg.wallets[1]!.address, label: "B", at: 0, buys: 0, sells: 0, score: null },
  ]);
});

test("gain d'une position : calculé sur ce qui reste à vendre", () => {
  const p = { costSol: 1, initialRaw: "100", remainingRaw: "50", valueSol: 0.75 };
  assert.equal(gainPct(p as never), 50);
});

test("tableau de bord : dit ce qui manque avant l'argent réel", () => {
  const cfg = ConfigSchema.parse({ wallets: ["A", "B"].map((c) => ({ address: c.repeat(40), label: c })) });
  const engine = new Engine(cfg, newState(10, 0), {} as never), board = new Board("absent");
  const see = (real: boolean) => board.snapshot(engine, cfg, real, true, false, undefined, real ? "W" : undefined);
  assert.equal(see(false).missing.length, 3);
  assert.deepEqual([see(true).missing, see(true).wallet, see(true).real], [[], "W", true]);
  for (let i = 0; i < 100; i++) board.journal({ type: "close", at: i * 86_400_000 / 6, pnlSol: 0.01 });
  assert.deepEqual(see(false).missing, []);
});

test("tableau de bord : le script de la page est valide", () => {
  const page = readFileSync(new URL("../src/dashboard.html", import.meta.url), "utf8");
  new Script(/<script>([\s\S]*)<\/script>/.exec(page)![1]!);
});

test("tableau de bord : demandes d'argent mal formées refusées", () => {
  const cfg = ConfigSchema.parse({ wallets: ["A", "B"].map((c) => ({ address: c.repeat(40), label: c })) });
  const engine = new Engine(cfg, newState(10, Date.now()), { save() {}, log() {}, now: Date.now } as never);
  setFunds(engine, '{"add":2.5}'); assert.equal(engine.state.cashSol, 12.5);
  setFunds(engine, '{"stake":"0.4","dailyLoss":"1","stopLossPct":"25","takeProfits":["50","100","300"],"protectAfterPct":"0"}'); assert.equal(cfg.entry.positionSol, 0.4);
  for (const bad of ["{}", '{"add":"abc"}', '{"add":""}', '{"add":null}', '{"stake":1}', '{"add":1,"stake":2}']) assert.throws(() => setFunds(engine, bad));
  assert.equal(engine.state.cashSol, 12.5);
});
