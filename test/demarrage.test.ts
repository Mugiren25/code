import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const ROOT = join(import.meta.dirname, "..");
/** Chaque programme ouvert par start.ps1, avec des fichiers dont il ne peut pas se passer. */
const PROGRAMS = {
  "src/trading/index.ts": ["src/trading/analysis.ts", "src/store.ts", "src/trading/page/monde.json"],
  "src/index.ts": ["src/engine.ts", "src/report.ts", "src/dashboard.html"],
  "src/report.ts": ["src/store.ts"],
  "src/check.ts": ["src/market.ts"],
  "src/setup-real.ts": ["src/real.ts"],
};

for (const [program, needed] of Object.entries(PROGRAMS)) test(`vérification avant démarrage, ${program} : complet, il passe sans rien lancer, et un fichier perdu est vu tout de suite`, () => {
  const dir = mkdtempSync(join(tmpdir(), "bot-"));
  try {
    cpSync(join(ROOT, "src"), join(dir, "src"), { recursive: true }); cpSync(join(ROOT, "package.json"), join(dir, "package.json"));
    symlinkSync(join(ROOT, "node_modules"), join(dir, "node_modules"), "junction");
    const run = () => spawnSync(process.execPath, [program, "--verifier"], { cwd: dir, encoding: "utf8", timeout: 20_000 });
    const before = readdirSync(dir), whole = run();
    assert.deepEqual([whole.status, whole.stdout, readdirSync(dir)], [0, "", before], whole.stderr); // ni message, ni dossier « data »
    for (const lost of [program, ...needed]) {
      const away = join(dir, "ailleurs"); cpSync(join(dir, lost), away); rmSync(join(dir, lost));
      const broken = run(); assert.equal(broken.status, 1, lost); assert.match(broken.stderr, new RegExp(lost.split("/").at(-1)!));
      cpSync(away, join(dir, lost));
    }
    assert.equal(run().status, 0, "réparé");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
