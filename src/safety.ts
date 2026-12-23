import { z } from "zod";
import type { Config } from "./config.ts";
import type { Rpc } from "./solana.ts";
import type { Pair } from "./types.ts";

export interface SafetyFacts {
  liquidityUsd: number | null;
  mintAuthority: string | null;
  freezeAuthority: string | null;
  extensions: string[];
  supply: bigint;
  /** Hors pools de liquidité, regroupés par propriétaire. */
  holders: { owner: string; amount: bigint }[];
}

/** Extensions Token-2022 sans effet sur la revente. Toute autre extension est refusée. */
const HARMLESS = new Set(["metadataPointer", "tokenMetadata", "groupPointer", "groupMemberPointer", "tokenGroup", "tokenGroupMember"]);
export const riskyExtensions = (list: string[]) => list.filter((e) => !HARMLESS.has(e));

/** Comptes qui détiennent les réserves des pools Raydium et Meteora. */
const POOL_AUTHORITIES = [
  "5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1",
  "GpMZbSM2GgvTKHJirzeGfMFoaZ8UR2X7F4v8vHTvxFbL",
  "HLnpSz9h2S4hiLQ43rnSD9XkcUThA7B8hQMKmDaiTLcC",
];

/** Rend les raisons de refus. Liste vide = accepté. */
export function evaluateSafety(f: SafetyFacts, cfg: Config["safety"]): string[] {
  const out: string[] = [];
  if (f.liquidityUsd === null) out.push("liquidité inconnue");
  else if (f.liquidityUsd < cfg.minLiquidityUsd) out.push(`liquidité trop faible ($${Math.round(f.liquidityUsd)})`);
  if (f.mintAuthority) out.push("le créateur peut encore créer des tokens");
  if (f.freezeAuthority) out.push("le créateur peut geler les tokens");
  const risky = riskyExtensions(f.extensions);
  if (risky.length) out.push(`extensions à risque : ${risky.join(", ")}`);
  if (f.supply <= 0n || f.holders.length === 0) return [...out, "répartition de l'offre inconnue"];
  const share = (n: bigint) => Number((n * 10000n) / f.supply) / 100;
  const sorted = f.holders.map((h) => h.amount).sort((a, b) => (a < b ? 1 : -1));
  const top1 = share(sorted[0]!), top10 = share(sorted.slice(0, 10).reduce((a, b) => a + b, 0n));
  if (top1 > cfg.maxSingleHolderPct) out.push(`un wallet détient ${top1.toFixed(1)}% de l'offre`);
  if (top10 > cfg.maxTop10Pct) out.push(`les 10 premiers détiennent ${top10.toFixed(1)}% de l'offre`);
  return out;
}

const MintAccount = z.object({ value: z.object({ data: z.object({ parsed: z.object({
  type: z.literal("mint"),
  info: z.object({
    mintAuthority: z.string().nullable(), freezeAuthority: z.string().nullable(), supply: z.string(),
    extensions: z.array(z.object({ extension: z.string() })).optional(),
  }),
}) }) }) });
const Largest = z.object({ value: z.array(z.object({ address: z.string(), amount: z.string() })) });
const Owners = z.object({ value: z.array(z.object({ data: z.object({ parsed: z.object({
  info: z.object({ owner: z.string() }),
}) }) })) });

export async function getMintInfo(rpc: Pick<Rpc, "call">, mint: string) {
  const { info } = MintAccount.parse(await rpc.call("getAccountInfo", [mint, { encoding: "jsonParsed", commitment: "confirmed" }])).value.data.parsed;
  return { mintAuthority: info.mintAuthority, freezeAuthority: info.freezeAuthority, supply: BigInt(info.supply), extensions: (info.extensions ?? []).map((e) => e.extension) };
}

/** Toute donnée absente ou inattendue lève une erreur, donc bloque l'achat. */
export async function getSafetyFacts(rpc: Pick<Rpc, "call">, mint: string, pairs: Pair[]): Promise<SafetyFacts> {
  const info = await getMintInfo(rpc, mint);
  const largest = Largest.parse(await rpc.call("getTokenLargestAccounts", [mint, { commitment: "confirmed" }])).value;
  const owners = Owners.parse(await rpc.call("getMultipleAccounts", [largest.map((a) => a.address), { encoding: "jsonParsed", commitment: "confirmed" }])).value;
  const pools = new Set([...POOL_AUTHORITIES, ...pairs.map((p) => p.address)]);
  const byOwner = new Map<string, bigint>();
  largest.forEach((a, i) => {
    const owner = owners[i]!.data.parsed.info.owner;
    if (!pools.has(owner)) byOwner.set(owner, (byOwner.get(owner) ?? 0n) + BigInt(a.amount));
  });
  return {
    liquidityUsd: pairs[0]?.liquidityUsd ?? null,
    ...info,
    holders: [...byOwner].map(([owner, amount]) => ({ owner, amount })),
  };
}
