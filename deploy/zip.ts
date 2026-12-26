/**
 * Fabrique le zip du bot de trading à partir du dernier commit : node deploy/zip.ts Bot-de-trading.zip
 * Le bot y tient dans un seul fichier, bot.zip, que l'installation ouvre elle-même : un dossier extrait ne peut plus perdre un fichier du bot en route.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const out = process.argv[2];
if (!out) throw new Error("Donne le nom du zip à créer.");
// Sans la conversion des fins de ligne de Windows : le zip est le même partout.
const archive = (to: string, ...what: string[]) => execFileSync("git", ["-c", "core.autocrlf=false", "archive", "--format=zip", "-o", to, ...what], { cwd: join(import.meta.dirname, ".."), stdio: "inherit" });
const tmp = mkdtempSync(join(tmpdir(), "zip-")), bot = join(tmp, "bot.zip");
try {
  archive(bot, "HEAD", "package.json", "package-lock.json", "src");
  archive(resolve(out), "--prefix=deploy/windows/", `--add-file=${bot}`, "--prefix=", "HEAD", "INSTALLER-BOT-TRADING.bat", "deploy/windows");
} finally { rmSync(tmp, { recursive: true, force: true }); }
