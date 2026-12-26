import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const ROOT = join(import.meta.dirname, "..");

test("vérification avant démarrage : le bot complet passe sans rien lancer, un fichier perdu est vu tout de suite", () => {
  const dir = mkdtempSync(join(tmpdir(), "bot-"));
  try {
    cpSync(join(ROOT, "src"), join(dir, "src"), { recursive: true }); cpSync(join(ROOT, "package.json"), join(dir, "package.json"));
    symlinkSync(join(ROOT, "node_modules"), join(dir, "node_modules"), "junction");
    const run = () => spawnSync(process.execPath, ["src/trading/index.ts", "--verifier"], { cwd: dir, encoding: "utf8", timeout: 20_000 });
    const whole = run();
    assert.deepEqual([whole.status, whole.stdout, existsSync(join(dir, "data"))], [0, "", false], whole.stderr);
    for (const lost of ["src/trading/analysis.ts", "src/store.ts", "src/trading/page/monde.json"]) {
      const away = join(dir, "ailleurs"); cpSync(join(dir, lost), away); rmSync(join(dir, lost));
      const broken = run(); assert.equal(broken.status, 1, lost); assert.match(broken.stderr, new RegExp(lost.split("/").at(-1)!));
      cpSync(away, join(dir, lost));
    }
    assert.equal(run().status, 0, "réparé");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
