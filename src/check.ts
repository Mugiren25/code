/** Teste chaque service avec de vraies requêtes, sans rien acheter. Usage : npm run check [mint] */
import { loadEnv } from "./config.ts";
import { ConfigSchema } from "./config.ts";
import { getPairs, Jupiter } from "./market.ts";
import { createNarrative } from "./narrative.ts";
import { evaluateSafety, getSafetyFacts } from "./safety.ts";
import { Rpc } from "./solana.ts";
import type { Pair } from "./types.ts";

if (process.argv.includes("--verifier")) process.exit(0); // voir index.ts

const mint = process.argv[2] ?? "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263"; // BONK
const env = loadEnv();
const cfg = ConfigSchema.parse({ wallets: [{ address: mint, label: "x" }], entry: { minWallets: 1 } });
let failed = false;
async function step<T>(name: string, run: () => Promise<T>): Promise<T | undefined> {
  try { const r = await run(); console.log(`OK     ${name}`); return r; }
  catch (e) { failed = true; console.log(`ÉCHEC  ${name} : ${(e as Error).message.slice(0, 300)}`); return undefined; }
}
const pairs = await step("DexScreener", () => getPairs(mint));
if (pairs?.[0]) console.log(`       ${pairs[0].symbol}, liquidité $${pairs[0].liquidityUsd}`);
const facts = await step("RPC Solana (sécurité du token)", () => getSafetyFacts(new Rpc(env.rpcUrl), mint, pairs ?? []));
if (!facts) console.log("       Sans cette vérification, le bot refuse tous les achats. Si le message dit « overloaded » ou « try again », ton adresse est bonne : réessaie dans quelques minutes. Sinon, vérifie ton adresse RPC.");
if (facts) console.log(`       refus : ${evaluateSafety(facts, cfg.safety).join(" ; ") || "aucun"}`);
const jup = new Jupiter(env.jupiterKey);
const raw = await step("Jupiter achat", () => jup.buy(mint, 0.1));
if (raw) { const back = await step("Jupiter vente", () => jup.sell(mint, raw)); console.log(`       0.1 SOL aller-retour = ${back} SOL`); }
if (env.anthropicKey && pairs?.[0]) {
  const n = await step("Claude (narrative)", () => createNarrative(env.anthropicKey!, cfg.narrative)(pairs[0] as Pair));
  if (n) console.log(`       ${n.score}/100, ${n.theme} : ${n.reason}`);
} else console.log("--     Claude : non testé");
process.exitCode = failed ? 1 : 0;
