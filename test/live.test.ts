import assert from "node:assert/strict";
import { test } from "node:test";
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
  assert.deepEqual([isSpam({ x: 1 }, [run(DEX)]), isSpam(null, [run(SYS), run(TOKEN)]), isSpam(null, [run(SYS), run(DEX)]), isSpam(null, []), isSpam(null, [run(SYS), "Log truncated"])], [true, true, false, false, false]);
  const calls: string[] = []; let hidden = 1;
  const w = new WalletWatcher({ call: async (m, p) => { calls.push(m); if (m === "getSignaturesForAddress") return ["c", "b", "a"].map((signature) => ({ signature, err: null, blockTime: null })); return hidden-- > 0 ? null : { p }; } }, 600_000, 1);
  await w.read("W", "a", () => {}); assert.equal(calls.length, 2, "réessaie si elle n'est pas encore visible");
  await w.read("W", "a", () => {}); w.skip("W", "b"); calls.length = 0;
  const cursors = { W: "0" }; await w.poll("W", cursors, () => {});
  assert.deepEqual([calls, cursors.W], [["getSignaturesForAddress", "getTransaction"], "c"], "seule la transaction jamais vue est lue");
  const broken = new WalletWatcher({ call: async () => { throw new Error("réseau"); } }, 1, 1); await assert.rejects(broken.read("W", "z", () => {}), /réseau/);
});

test("direct : un wallet bombardé est coupé du direct, une seule fois, sans gêner les autres", () => {
  const real = globalThis.WebSocket; let ws!: any;
  globalThis.WebSocket = class { static OPEN = 1; readyState = 1; sent: any[] = []; constructor() { ws = this; } send(s: string) { this.sent.push(JSON.parse(s)); } close() {} } as any;
  try {
    const floods: string[] = [], got: string[] = [], f = new LiveFeed("https://rpc", ["A", "B"], (w) => got.push(w)); f.onFlood = (w) => floods.push(w);
    const msg = (o: object) => ws.onmessage({ data: JSON.stringify(o) }), alert = (subscription: number, err: unknown) => msg({ method: "logsNotification", params: { subscription, result: { value: { signature: "s", err, logs: [] } } } });
    f.start(); ws.onopen(); msg({ id: 1, result: 70 }); msg({ id: 2, result: 71 });
    for (let i = 0; i < 300; i++) alert(71, null); assert.deepEqual(floods, [], "un wallet très actif n'est pas bombardé");
    for (let i = 0; i < 300; i++) alert(70, { x: 1 });
    assert.deepEqual([floods, f.muted("A"), f.muted("B"), f.connected], [["A"], true, false, true]);
    assert.deepEqual(ws.sent.at(-1), { jsonrpc: "2.0", id: 0, method: "logsUnsubscribe", params: [70] });
    assert.equal(got.filter((w) => w === "A").length, 120);
    const first = ws; f.watch(["A", "B"]); f.start(); ws.onopen(); assert.equal(ws.sent.length, 1, "reste coupé après une reconnexion"); msg({ id: 1, result: 80 }); assert.equal(f.connected, true); f.stop(); ws.onclose();
    first.onclose(); // une vraie connexion se ferme seule ; sans ça, sa minuterie garde le test ouvert 90 secondes
  } finally { globalThis.WebSocket = real; }
});
