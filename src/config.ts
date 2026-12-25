import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";

const pct = z.number().positive().max(100);
const address = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/, "adresse Solana invalide");

export const ConfigSchema = z.strictObject({
  wallets: z.array(z.strictObject({ address, label: z.string().min(1) })).min(1),
  startingBalanceSol: z.number().positive().default(10),
  entry: z.strictObject({
    minWallets: z.number().int().min(1).default(2),
    windowMinutes: z.number().positive().default(10),
    positionSol: z.number().positive().default(0.2),
    maxPositions: z.number().int().min(1).default(3),
    cooldownMinutes: z.number().min(0).default(60),
  }).prefault({}),
  exit: z.strictObject({
    stopLossPct: pct.default(30),
    takeProfits: z.array(z.strictObject({ gainPct: z.number().positive(), sellPct: pct })).default([
      { gainPct: 50, sellPct: 33 }, { gainPct: 100, sellPct: 33 }, { gainPct: 300, sellPct: 34 },
    ]),
    /** Après ce gain, le trade est vendu s'il redescend au prix d'achat. 0 = jamais. */
    protectAfterPct: z.number().min(0).default(25),
    maxHoldMinutes: z.number().positive().default(240),
    walletsSellingToExit: z.number().int().min(1).default(1),
  }).prefault({}),
  risk: z.strictObject({ maxDailyLossSol: z.number().positive().default(0.5) }).prefault({}),
  safety: z.strictObject({
    minLiquidityUsd: z.number().min(0).default(15000),
    maxTop10Pct: pct.default(30),
    maxSingleHolderPct: pct.default(10),
    maxRoundTripLossPct: pct.default(15),
  }).prefault({}),
  /** Les 3 questions posées avant chaque achat. */
  questions: z.strictObject({
    enabled: z.boolean().default(true),
    /** Tokens plus anciens avec le même ticker. */
    maxOlderCopies: z.number().int().min(1).default(10),
    maxCreatorTokens: z.number().int().min(1).default(20),
    maxRise5mPct: z.number().positive().default(50),
    maxRiseSinceSignalPct: z.number().positive().default(30),
  }).prefault({}),
  /** Avis de RugCheck.xyz, Solana seulement. Achat refusé à partir de cette note, ou si un piège grave est signalé. */
  rugcheck: z.strictObject({ enabled: z.boolean().default(true), maxScore: z.number().min(1).max(100).default(40) }).prefault({}),
  narrative: z.strictObject({
    blockBelow: z.number().min(0).max(100).default(40),
    fullSizeFrom: z.number().min(0).max(100).default(70),
    webSearch: z.boolean().default(true),
    maxPerDay: z.number().int().min(0).default(50),
    model: z.string().default("claude-opus-5-6"),
  }).prefault({}),
  costs: z.strictObject({
    slippagePct: z.number().min(0).max(50).default(2),
    networkFeeSol: z.number().min(0).default(0.002),
  }).prefault({}),
  pollSeconds: z.number().min(1).default(5),
  /** Heure du bilan sur Telegram, à l'heure de l'ordinateur. */
  dailyReportHour: z.number().int().min(0).max(23).default(21),
}).superRefine((c, ctx) => {
  const fail = (message: string) => ctx.addIssue({ code: "custom", message });
  const distinct = new Set(c.wallets.map((w) => w.address)).size;
  if (distinct !== c.wallets.length) fail("wallets : une adresse est en double");
  if (c.entry.minWallets > distinct) fail(`entry.minWallets (${c.entry.minWallets}) dépasse le nombre de wallets suivis (${distinct})`);
  if (c.exit.walletsSellingToExit > c.entry.minWallets) fail("exit.walletsSellingToExit doit être <= entry.minWallets");
  if (c.exit.takeProfits.reduce((s, t) => s + t.sellPct, 0) > 100) fail("exit.takeProfits : le total de sellPct dépasse 100");
  if (c.exit.takeProfits.some((t, i, a) => i > 0 && t.gainPct <= a[i - 1]!.gainPct)) fail("exit.takeProfits : gainPct doit être croissant");
  if (c.narrative.blockBelow > c.narrative.fullSizeFrom) fail("narrative.blockBelow doit être <= fullSizeFrom");
});

export type Config = z.infer<typeof ConfigSchema>;

export function loadConfig(path = "config.json"): Config {
  if (!existsSync(path)) throw new Error(`${path} est absent. Copie config.example.json vers ${path} et mets-y tes wallets.`);
  const parsed = ConfigSchema.safeParse(JSON.parse(readFileSync(path, "utf8")));
  if (!parsed.success) throw new Error(`${path} est invalide :\n${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

export function loadEnv() {
  if (existsSync(".env")) process.loadEnvFile(".env");
  const e = process.env;
  if (!!e.TELEGRAM_BOT_TOKEN !== !!e.TELEGRAM_CHAT_ID) throw new Error("TELEGRAM_BOT_TOKEN et TELEGRAM_CHAT_ID vont ensemble.");
  return {
    rpcUrl: e.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com",
    anthropicKey: e.ANTHROPIC_API_KEY || undefined,
    jupiterKey: e.JUPITER_API_KEY || undefined,
    rpcOf: (name: string) => e[name] || undefined,
    telegram: e.TELEGRAM_BOT_TOKEN ? { token: e.TELEGRAM_BOT_TOKEN, chatId: e.TELEGRAM_CHAT_ID! } : undefined,
  };
}
