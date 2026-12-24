import assert from "node:assert/strict";
import { test } from "node:test";
import { pickWallets } from "../src/import.ts";
import { LiveFeed } from "../src/live.ts";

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
    msg({ method: "logsNotification", params: { subscription: 71 } });
    assert.deepEqual(got, ["B"]);
    f.watch(["A", "B", "C"]); assert.equal(f.connected, false); msg({ id: 2, result: 71 }); assert.equal(f.connected, false, "l'ancienne connexion ne compte plus");
    f.stop(); ws.onclose(); assert.equal(f.connected, false);
  } finally { globalThis.WebSocket = real; }
});
