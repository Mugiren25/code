/** Trois questions avant d'acheter : d'autres vont-ils acheter ? à quel prix ? est-ce la bonne version ? */
import { z } from "zod";
import type { Config } from "./config.ts";
import { fetchJson } from "./http.ts";
import { dexLimiter } from "./market.ts";
import type { Pair } from "./types.ts";

/** Au-delà, ce n'est plus une personne mais le compte d'une plateforme de lancement, partagé par tous ses utilisateurs. */
export const PLATFORM_TOKENS = 1000;

/** Un token trouvé en cherchant le symbole ou le nom. */
export interface Found { id: string; name: string; symbol: string; mcap: number; liquidity: number; createdAt: number | null; verified: boolean; devMints?: number | null }
export interface Answers { problems: string[]; text: string }

const same = (a: string, b: string) => a.trim().toUpperCase() === b.trim().toUpperCase();
const short = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 20);
const usd = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} M$` : `${Math.round(n / 1e3)} k$`);

/** Question 2 : le prix est fixé au premier achat repéré, et une bougie verte ne le change pas. */
export function askPrice(pair: Pair, firstFdv: number | null, q: Config["questions"]): string[] {
  const rise = firstFdv && pair.fdvUsd ? (pair.fdvUsd / firstFdv - 1) * 100 : 0, m5 = pair.change5m ?? 0;
  if (rise > q.maxRiseSinceSignalPct) return [`trop cher : +${Math.round(rise)}% depuis le premier achat repéré`];
  return m5 > q.maxRise5mPct ? [`bougie trop verte : +${Math.round(m5)}% en 5 min`] : [];
}

/** Questions 1 et 3. `minLiquidity` écarte les faux gros tokens, dont la capitalisation ne repose sur rien. */
export function askCopies(mint: string, pair: Pair, found: Found[], q: Config["questions"], minLiquidity: number): Answers {
  const id = mint.toLowerCase(), self = found.find((f) => f.id.toLowerCase() === id), others = found.filter((f) => f.id.toLowerCase() !== id);
  const problems: string[] = [], mcap = Math.max(pair.fdvUsd ?? 0, self?.mcap ?? 0), // DexScreener se trompe parfois de beaucoup
     born = self?.createdAt ?? pair.createdAt;
  const twins = others.filter((f) => same(f.symbol, pair.symbol)), older = born === null ? [] : twins.filter((f) => f.createdAt !== null && f.createdAt < born);
  const dev = self?.devMints ?? null;
  if (!self?.verified) {
    if (older.length >= q.maxOlderCopies) problems.push(`déjà fait au moins ${older.length} fois avant`);
    if (dev !== null && dev >= q.maxCreatorTokens && dev <= PLATFORM_TOKENS) problems.push(`le créateur a déjà lancé ${dev} tokens`);
    const better = others.filter((f) => f.liquidity >= minLiquidity && (same(f.symbol, pair.symbol) || same(f.name, pair.name)) && (f.mcap > mcap || (f.verified && same(f.name, pair.name))))
      .sort((a, b) => b.mcap - a.mcap)[0];
    if (better) problems.push(`pas la meilleure version : ${short(better.name)} (${short(better.symbol)}, ${better.id}) ${better.mcap > mcap ? `est plus gros, ${usd(better.mcap)}` : "est vérifié"}`);
  }
  return { problems, text: `${twins.length} copie(s) vue(s), ${older.length} plus ancienne(s)${dev !== null && dev <= PLATFORM_TOKENS ? `, ${dev} token(s) par ce créateur` : ""}.` };
}

const n = z.number().nullable().optional();
const Row = z.object({ chainId: z.string(), baseToken: z.object({ address: z.string(), name: z.string(), symbol: z.string() }), fdv: n, marketCap: n, liquidity: z.object({ usd: n }).nullable().optional(), pairCreatedAt: n });
/** Recherche DexScreener, limitée à un réseau. Une ligne par token : sa pool la plus liquide. */
export async function searchDex(query: string, chain: string): Promise<Found[]> {
  const raw = z.object({ pairs: z.array(z.unknown()).nullable().optional() }).parse(await fetchJson("DexScreener", `https://api.dexscreener.com/latest/dex/search?q=${encodeURIComponent(query.slice(0, 60))}`, {}, { limiter: dexLimiter })).pairs ?? [];
  const best = new Map<string, Found>();
  for (const p of raw) {
    const r = Row.safeParse(p);
    if (!r.success || r.data.chainId !== chain) continue;
    const d = r.data, f = { id: d.baseToken.address, name: d.baseToken.name, symbol: d.baseToken.symbol, mcap: d.marketCap ?? d.fdv ?? 0, liquidity: d.liquidity?.usd ?? 0, createdAt: d.pairCreatedAt ?? null, verified: false };
    const old = best.get(f.id);
    if (!old || f.liquidity > old.liquidity) best.set(f.id, f);
  }
  return [...best.values()];
}

/** Lance les recherches. Les premières sources priment : elles en savent plus sur un même token. Si toutes échouent, l'erreur bloque l'achat. */
export async function gather(searches: Promise<Found[]>[]): Promise<Found[]> {
  const done = await Promise.allSettled(searches), out = new Map<string, Found>();
  if (done.every((r) => r.status === "rejected")) throw new Error("recherche de copies impossible");
  for (const r of done) if (r.status === "fulfilled") for (const f of r.value) if (!out.has(f.id)) out.set(f.id, f);
  return [...out.values()];
}
/** Même ticker, et même nom avec un autre ticker. */
export const dexSearches = (pair: Pair, chain: string) => [`${pair.symbol} ${chain}`, ...(same(pair.name, pair.symbol) ? [] : [`${pair.name} ${chain}`])].map((q) => searchDex(q, chain));
