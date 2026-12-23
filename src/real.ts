/** Dossier, limites et clé du mode réel. Rien ici n'est utilisé en simulation. */
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { summarize, type Entry } from "./report.ts";
import type { Rpc } from "./solana.ts";
import { Wallet } from "./wallet.ts";

export const REAL_DIR = "data-live";
export const LimitsSchema = z.strictObject({
  /** Mise par achat. Divisée par deux quand la narrative n'est pas notée. */
  positionSol: z.number().positive().max(1).default(0.1),
  maxPositions: z.number().int().min(1).max(5).default(2),
  maxDailyLossSol: z.number().positive().max(5).default(0.15),
  /** Au-dessus, le bot refuse de démarrer : ce wallet ne doit contenir que ce que tu acceptes de perdre. */
  maxWalletSol: z.number().positive().max(20).default(1),
  /** Gardé pour payer les frais de vente. */
  reserveSol: z.number().min(0.01).default(0.02),
});
export type Limits = z.infer<typeof LimitsSchema>;

const keyPath = (dir: string) => join(dir, "wallet.key");
const limitsPath = (dir: string) => join(dir, "limits.json");

const autoPath = (dir: string) => join(dir, "auto.json");
/** Vrai si le bot doit passer seul en argent réel quand la simulation est prête. */
export const isAuto = (dir = REAL_DIR) => existsSync(autoPath(dir));
export const stopAuto = (dir = REAL_DIR) => rmSync(autoPath(dir), { force: true });

export function saveReal(secret: string, limits: Limits, dir = REAL_DIR, auto = false) {
  if (auto) writeFileSync(autoPath(dir), JSON.stringify({ at: Date.now() })); else stopAuto(dir); // avant la clé : jamais de clé sans son attente
  writeFileSync(limitsPath(dir), JSON.stringify(limits, null, 2));
  writeFileSync(keyPath(dir), secret.trim(), { mode: 0o600 });
}

export function loadReal(dir = REAL_DIR): { wallet: Wallet; limits: Limits } {
  if (!existsSync(keyPath(dir)) || !existsSync(limitsPath(dir))) throw new Error("Le mode réel n'est pas activé. Lance d'abord « Activer le mode reel ».");
  const limits = LimitsSchema.safeParse(JSON.parse(readFileSync(limitsPath(dir), "utf8")));
  if (!limits.success) throw new Error(`${limitsPath(dir)} est invalide :\n${z.prettifyError(limits.error)}`);
  return { wallet: new Wallet(readFileSync(keyPath(dir), "utf8")), limits: limits.data };
}

/** Vérifie la clé du wallet réservé au bot. Lève une phrase claire si elle ne convient pas. */
export async function checkWallet(secret: string, tracked: string[], rpc: Pick<Rpc, "call">) {
  const { address } = new Wallet(secret), max = LimitsSchema.parse({}).maxWalletSol;
  if (tracked.includes(address)) throw new Error("Cette adresse fait partie des wallets suivis. Prends un wallet neuf.");
  const { value } = await rpc.call("getBalance", [address]) as { value: number };
  const balance = value / 1e9;
  if (balance > max) throw new Error(`Ce wallet contient plus de ${max} SOL. Laisse seulement ce que tu acceptes de perdre, puis recommence.`);
  return { address, balance };
}

/** Ce qui manque à la simulation avant de risquer de l'argent. Vide = prêt. */
export function notReady(entries: Entry[]): string[] {
  const closes = entries.filter((e) => e.type === "close" && e.pnlSol !== undefined);
  const pnls = closes.map((e) => e.pnlSol!).sort((a, b) => b - a);
  const total = pnls.reduce((a, b) => a + b, 0), without3 = pnls.slice(3).reduce((a, b) => a + b, 0);
  const days = closes.length ? (Math.max(...closes.map((e) => e.at ?? 0)) - Math.min(...closes.map((e) => e.at ?? 0))) / 86_400_000 : 0;
  return [
    ...(pnls.length < 100 ? [`${pnls.length} trades simulés terminés sur les 100 conseillés`] : []),
    ...(days < 14 ? [`${Math.floor(days)} jour(s) de simulation sur les 14 conseillés`] : []),
    ...(total <= 0 ? ["la simulation ne gagne pas d'argent"] : without3 <= 0 ? ["sans les 3 meilleurs trades, la simulation perd de l'argent"] : []),
  ];
}
export { summarize };
