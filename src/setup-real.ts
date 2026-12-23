/** Activation du mode réel, à lancer par l'utilisateur sur son ordinateur. */
import { existsSync, readFileSync, rmSync } from "node:fs";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { loadConfig, loadEnv } from "./config.ts";
import { LimitsSchema, notReady, REAL_DIR, saveReal, summarize } from "./real.ts";
import { Rpc } from "./solana.ts";
import { Store } from "./store.ts";
import { Wallet } from "./wallet.ts";

let hidden = false;
const out = new Writable({ write(chunk, _e, done) { if (!hidden) process.stdout.write(chunk); done(); } });
const rl = createInterface({ input: process.stdin, output: out, terminal: process.stdin.isTTY });
const lines = rl[Symbol.asyncIterator]();
async function ask(question: string, secret = false): Promise<string> {
  process.stdout.write(question);
  hidden = secret;
  const { value, done } = await lines.next();
  hidden = false;
  if (secret) process.stdout.write("\n");
  if (done) throw new Error("Annulé. Rien n'a été activé.");
  return String(value).trim();
}

async function main() {
  const store = new Store(REAL_DIR), unlock = store.lock(); // refuse si le bot réel tourne
  process.on("exit", unlock);
  if (existsSync(`${REAL_DIR}/wallet.key`)) {
    const again = await ask("Le mode réel est déjà activé. Tape SUPPRIMER pour effacer la clé de cet ordinateur, ou Entrée pour garder : ");
    if (again === "SUPPRIMER") { rmSync(`${REAL_DIR}/wallet.key`); console.log("Clé effacée. Le mode réel est désactivé. Le wallet et son contenu ne changent pas."); }
    return;
  }
  console.log("MODE RÉEL : le bot achètera et vendra tout seul avec de vrais SOL.\nTu peux perdre tout ce que contient le wallet du bot.\n");
  const journal = new Store().journalPath;
  const entries = existsSync(journal) ? readFileSync(journal, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  console.log(`Ta simulation :\n${summarize(entries)}\n`);
  const missing = notReady(entries);
  if (missing.length) {
    console.log(`Je te déconseille d'activer le mode réel maintenant :\n${missing.map((m) => `- ${m}`).join("\n")}\n`);
    if (await ask("Tape JE CONTINUE QUAND MEME, ou Entrée pour arrêter : ") !== "JE CONTINUE QUAND MEME") { console.log("Rien n'a été activé. Bonne décision."); return; }
  }
  console.log("\nColle la clé privée du compte RÉSERVÉ AU BOT. Jamais celle de ton wallet principal, jamais les 12 mots.");
  const secret = await ask("Clé privée (rien ne s'affiche, c'est normal) : ", true);
  const wallet = new Wallet(secret);
  if (loadConfig().wallets.some((w) => w.address === wallet.address)) throw new Error("Cette adresse fait partie des wallets suivis. Prends un wallet neuf.");
  const { value } = await new Rpc(loadEnv().rpcUrl).call("getBalance", [wallet.address]) as { value: number };
  const limits = LimitsSchema.parse({});
  console.log(`\nAdresse : ${wallet.address}\nSolde : ${(value / 1e9).toFixed(4)} SOL`);
  if (value / 1e9 > limits.maxWalletSol) throw new Error(`Ce wallet contient plus de ${limits.maxWalletSol} SOL. Laisse seulement ce que tu acceptes de perdre, puis recommence.`);
  console.log(`Limites : ${limits.positionSol} SOL maximum par achat (${limits.positionSol / 2} sans clé Claude), ${limits.maxPositions} positions, achats bloqués après ${limits.maxDailyLossSol} SOL perdus dans la journée.`);
  if (await ask("\nC'est bien l'adresse du wallet du bot ? Tape ARGENT REEL pour activer, ou Entrée pour annuler : ") !== "ARGENT REEL") { console.log("Rien n'a été activé."); return; }
  saveReal(secret, limits);
  console.log("\nMode réel activé, mais PAS démarré. La clé reste sur cet ordinateur.");
}
main().catch((e) => { console.error(`ERREUR : ${(e as Error).message}`); process.exitCode = 1; }).finally(() => rl.close());
