/**
 * Fabrique le zip d'un bot à partir du dernier commit :
 *   node deploy/zip.ts Bot-de-trading.zip
 *   node deploy/zip.ts --memecoin PolarTrade.zip
 * Le bot y tient dans un seul fichier, bot.zip, que l'installation ouvre elle-même : un dossier extrait ne peut plus perdre un fichier du bot en route.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const memecoin = process.argv.includes("--memecoin"), out = process.argv.slice(2).find((a) => !a.startsWith("--"));
if (!out) throw new Error("Donne le nom du zip à créer.");
const root = join(import.meta.dirname, "..");
// Réglages de la personne, absents de GitHub : pris dans ce dossier s'ils y sont. Le zip est donc pour elle seule.
const own = memecoin ? ["config.json", "wallets-a-retirer.json"].filter((f) => existsSync(join(root, f))) : [];
// Sans la conversion des fins de ligne de Windows : le zip est le même partout.
const archive = (to: string, ...what: string[]) => execFileSync("git", ["-c", "core.autocrlf=false", "archive", "--format=zip", "-o", to, ...what], { cwd: root, stdio: "inherit" });
const tmp = mkdtempSync(join(tmpdir(), "zip-")), bot = join(tmp, "bot.zip");
try {
  archive(bot, "HEAD", "package.json", "package-lock.json", "src", ...(memecoin ? ["config.example.json"] : []));
  archive(resolve(out), "--prefix=deploy/windows/", `--add-file=${bot}`, "--prefix=", ...own.map((f) => `--add-file=${f}`), "HEAD", ...(memecoin ? ["INSTALLER-WINDOWS.bat", "TUTORIEL-MODE-REEL.html"] : ["INSTALLER-BOT-TRADING.bat"]), "deploy/windows");
} finally { rmSync(tmp, { recursive: true, force: true }); }
if (memecoin && !own.includes("config.json")) console.log("Sans config.json, ce zip peut mettre à jour un bot déjà installé, mais pas servir à une première installation.");
