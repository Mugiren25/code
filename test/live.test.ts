import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { pickWallets } from "../src/import.ts";
import { isSpam, LiveFeed } from "../src/live.ts";
import { WalletWatcher } from "../src/solana.ts";

test("import Axiom : filtre par groupe, sans doublon", () => {
  const w = (a: string, groups: string[]) => ({ trackedWalletAddress: a, name: ` ${a} `, emoji: "x", groups });
  assert.deepEqual(pickWallets([w("a", ["Main"]), w("b", ["Main", "SMART"]), w("c", ["COPY"]), w("b", ["SMART"])], ["SMART", "COPY"]),
    [{ address: "b", label: "b" }, { address: "c", label: "c" }]);
});

test("direct : connecté une fois tous les wallets confirmés, puis relie chaque alerte à son wallet", () => {
  const real = globalThis.WebSocket;
  let ws!: any;
  globalThis.WebSocket = class { static OPEN = 1; readyState = 1; sent: any[] = []; constructor() { ws = this; } send(s: string) { this.sent.push(JSON.parse(s)); } close() {} } as any;
  try {
    const got: string[] = [], f = new LiveFeed("https://rpc", ["A", "B"], (w) => got.push(w));
    f.start(); ws.onopen();
    const msg = (o: object) => ws.onmessage({ data: JSON.stringify(o) });
    msg({ id: 1, result: 70 }); assert.equal(f.connected, false);
    msg({ id: 2, result: 71 }); assert.equal(f.connected, true);
    msg({ method: "logsNotification", params: { subscription: 71, result: { value: { signature: "s", err: null, logs: [] } } } });
    assert.deepEqual(got, ["B"]);
    f.watch(["A", "B", "C"]); assert.equal(f.connected, false); msg({ id: 2, result: 71 }); assert.equal(f.connected, false, "l'ancienne connexion ne compte plus");
    f.stop(); ws.onclose(); assert.equal(f.connected, false);
  } finally { globalThis.WebSocket = real; }
});

test("direct : les échecs et les simples envois ne coûtent rien, le reste est lu une seule fois", async () => {
  const run = (p: string) => `Program ${p} invoke [1]`, SYS = "11111111111111111111111111111111", TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", DEX = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
  assert.deepEqual([isSpam({ x: 1 }, [run(DEX)]), isSpam(null, [run(SYS), run(TOKEN)]), isSpam(null, [run(SYS), run(DEX), run(TOKEN)]), isSpam(null, []), isSpam(null, [run(SYS), "Log truncated"])], [true, true, false, false, false]);
  // Vu en vrai le 26/12/2026 chez 7 wallets connus : un programme inconnu est appelé, mais aucun token ne bouge.
  assert.equal(isSpam(null, [run("FxrCvG7eeBjZYkweQTRVUqJWySK9uuDBTrbAehBuwmE3")]), true, "sans token déplacé, ce n'est pas un trade");
  const calls: string[] = []; let hidden = 1;
  const w = new WalletWatcher({ call: async (m, p) => { calls.push(m); if (m === "getSignaturesForAddress") return ["c", "b", "a"].map((signature) => ({ signature, err: null, blockTime: null })); return hidden-- > 0 ? null : { p }; } }, 600_000, 1);
  await w.read("W", "a", () => {}); assert.equal(calls.length, 2, "réessaie si elle n'est pas encore visible");
  await w.read("W", "a", () => {}); w.skip("W", "b"); calls.length = 0;
  const cursors = { W: "0" }; await w.poll("W", cursors, () => {});
  assert.deepEqual([calls, cursors.W], [["getSignaturesForAddress", "getTransaction"], "c"], "seule la transaction jamais vue est lue");
  const broken = new WalletWatcher({ call: async () => { throw new Error("réseau"); } }, 1, 1); await assert.rejects(broken.read("W", "z", () => {}), /réseau/);
});

test("direct : seul un wallet dont les fausses transactions coûtent vraiment cher est coupé, puis repris 6 h après", () => {
  const real = globalThis.WebSocket; let ws!: any;
  globalThis.WebSocket = class { static OPEN = 1; readyState = 1; sent: any[] = []; constructor() { ws = this; } send(s: string) { this.sent.push(JSON.parse(s)); } close() {} } as any;
  mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"] });
  try {
    const floods: string[] = [], got: string[] = [], f = new LiveFeed("https://rpc", ["A", "B"], (w) => got.push(w)); f.onFlood = (w) => floods.push(w);
    const open = () => { ws.onopen(); for (const m of ws.sent.filter((x: any) => x.method === "logsSubscribe")) msg({ id: m.id, result: m.params[0].mentions[0] === "A" ? 70 : 71 }); };
    const msg = (o: object) => ws.onmessage({ data: JSON.stringify(o) }), alert = (subscription: number, err: unknown, size = 200) => msg({ method: "logsNotification", params: { subscription, result: { value: { signature: "s", err, logs: ["x".repeat(size)] } } } });
    f.start(); open();
    for (let i = 0; i < 200; i++) alert(71, null, 100_000); assert.deepEqual(floods, [], "un wallet très actif n'est pas bombardé");
    for (let i = 0; i < 3000; i++) alert(70, { x: 1 }); assert.deepEqual(floods, [], "une rafale de petites fausses transactions ne coûte presque rien : il reste suivi en direct");
    for (let i = 0; i < 200; i++) alert(70, { x: 1 }, 100_000);
    assert.deepEqual([floods, f.muted("A"), f.muted("B"), f.connected], [["A"], true, false, true]);
    assert.deepEqual(ws.sent.at(-1), { jsonrpc: "2.0", id: 0, method: "logsUnsubscribe", params: [70] });
    const first = ws; f.watch(["A", "B"]); ws.onclose(); mock.timers.tick(5000); assert.notEqual(ws, first); open(); assert.equal(ws.sent.length, 1, "reste coupé après une reconnexion"); assert.equal(f.connected, true);
    const resumes = (when: string) => { // B donne des nouvelles pendant les 6 h
      const before = ws;
      for (let i = 0; i < 720 && f.muted("A"); i++) { assert.equal(ws, before, "pas de reconnexion pendant la coupure"); mock.timers.tick(30_000); alert(71, null); }
      mock.timers.tick(40_000); assert.notEqual(ws, before, when); open();
      assert.deepEqual(ws.sent.map((x: any) => x.params[0].mentions[0]), ["A", "B"], "il est de nouveau suivi en direct");
    };
    resumes("coupé avant cette connexion");
    for (let i = 0; i < 101; i++) alert(70, { x: 1 }, 100_000);
    assert.deepEqual([floods, f.muted("A")], [["A", "A"], true]); resumes("coupé pendant cette connexion");
    f.stop(); ws.onclose();
  } finally { mock.timers.reset(); globalThis.WebSocket = real; }
});

test("lecture de contrôle : un wallet bombardé ne coûte que quelques lectures, et son vrai trade est vu", async () => {
  const sig = (signature: string, slot: number) => ({ signature, slot, err: null, blockTime: null }), read: string[] = [];
  const pack = (from: number) => Array.from({ length: 450 }, (_, i) => sig(`f${from + i}`, from + Math.floor(i / 9))); // des paquets de 9 dans le même bloc
  let list = [...pack(1000), sig("vrai", 999), ...pack(100)];
  const w = new WalletWatcher({ call: async (m, p) => { if (m === "getSignaturesForAddress") return structuredClone(list); read.push(p[0] as string); return { p }; } }, 600_000), cursors = { W: "avant" };
  await w.poll("W", cursors, () => {});
  assert.deepEqual([read, cursors.W], [["vrai"], "f1000"], "901 transactions, une seule lecture payée");
  read.length = 0; list = Array.from({ length: 300 }, (_, i) => sig(`s${i}`, 5000 - i)); await w.poll("W", cursors, () => {});
  assert.deepEqual([read, cursors.W], [["s4", "s3", "s2", "s1", "s0"], "s0"], "jamais plus de 5 lectures, les plus récentes");
  read.length = 0; list = Array.from({ length: 20 }, (_, i) => sig(`n${i}`, 6000)); await w.poll("W", cursors, () => {});
  assert.equal(read.length, 20, "un wallet normal est lu en entier, même avec plusieurs trades dans le même bloc");
});
