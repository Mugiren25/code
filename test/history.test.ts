import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { History } from "../src/history.ts";
import type { Report } from "../src/scan.ts";

const r = (mint: string, mcap: number | null) => ({ mint, name: mint, symbol: "S", title: "PAS VÉRIFIÉ", verified: false, danger: 0, mcap, risk: { level: 2 } }) as Report;

test("historique des CA : une ligne par token, gardé après un redémarrage", () => {
  const dir = mkdtempSync(join(tmpdir(), "ca-")), path = join(dir, "ca.json"), h = new History(path, () => {});
  h.add(r("A", 100), 1); h.add(r("B", null), 2); h.add(r("A", 50), 3);
  const again = new History(path, () => {});
  assert.deepEqual(again.list.map((c) => [c.mint, c.count, c.firstAt, c.at, c.firstMcap, c.mcap]), [["A", 2, 1, 3, 100, 50], ["B", 1, 2, 2, null, null]]);
  for (let i = 0; i < 250; i++) again.add(r(`t${i}`, 1));
  assert.equal(again.list.length, 200);
});

test("historique des CA : un fichier abîmé est mis de côté, pas effacé", () => {
  const dir = mkdtempSync(join(tmpdir(), "ca-")), path = join(dir, "ca.json"), logs: string[] = [];
  writeFileSync(path, "{cassé");
  const h = new History(path, (t) => logs.push(t));
  h.add(r("A", 1));
  assert.equal(logs.length, 1);
  assert.equal(readdirSync(dir).length, 2);
});
