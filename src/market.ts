import { z } from "zod";
import { fetchJson, HttpError, RateLimiter } from "./http.ts";
import { WSOL } from "./solana.ts";
import type { Pair } from "./types.ts";

const num = z.number().nullable().optional();
const PairSchema = z.object({
  pairAddress: z.string(),
  baseToken: z.object({ address: z.string(), name: z.string(), symbol: z.string() }),
  liquidity: z.object({ usd: num }).nullable().optional(),
  volume: z.object({ h24: num }).nullable().optional(),
  fdv: num, pairCreatedAt: num,
  info: z.object({
    websites: z.array(z.object({ url: z.string() })).nullable().optional(),
    socials: z.array(z.object({ url: z.string().optional() })).nullable().optional(),
  }).nullable().optional(),
});

/** Toutes les pools du token, la plus liquide en premier. */
export function parsePairs(raw: unknown, mint: string): Pair[] {
  return z.array(PairSchema).parse(raw)
    .filter((p) => p.baseToken.address === mint)
    .map((p) => ({
      address: p.pairAddress, name: p.baseToken.name, symbol: p.baseToken.symbol,
      liquidityUsd: p.liquidity?.usd ?? null, fdvUsd: p.fdv ?? null,
      volume24hUsd: p.volume?.h24 ?? null, createdAt: p.pairCreatedAt ?? null,
      links: [...(p.info?.websites ?? []), ...(p.info?.socials ?? [])].flatMap((l) => l.url ? [l.url] : []),
    }))
    .sort((a, b) => (b.liquidityUsd ?? -1) - (a.liquidityUsd ?? -1));
}

const dexLimiter = new RateLimiter(250);
export async function getPairs(mint: string): Promise<Pair[]> {
  return parsePairs(await fetchJson("DexScreener", `https://api.dexscreener.com/tokens/v1/solana/${mint}`, {}, { limiter: dexLimiter }), mint);
}

/** Le token existe mais plus personne ne l'échange : à distinguer d'une panne réseau. */
export class NoRouteError extends Error {}
const NO_ROUTE = /COULD_NOT_FIND_ANY_ROUTE|NO_ROUTES_FOUND|TOKEN_NOT_TRADABLE|Could not find any route/i;

export class Jupiter {
  private key: string | undefined;
  private limiter: RateLimiter;
  constructor(key?: string) {
    this.key = key;
    this.limiter = new RateLimiter(key ? 1050 : 2100);
  }
  private async quote(input: string, output: string, amount: bigint): Promise<bigint> {
    const host = this.key ? "api.jup.ag" : "lite-api.jup.ag";
    const q = new URLSearchParams({ inputMint: input, outputMint: output, amount: String(amount), slippageBps: "500" });
    try {
      const raw = await fetchJson("Jupiter", `https://${host}/swap/v1/quote?${q}`,
        { headers: this.key ? { "x-api-key": this.key } : {} }, { limiter: this.limiter });
      return BigInt(z.object({ outAmount: z.string().regex(/^\d+$/) }).parse(raw).outAmount);
    } catch (e) {
      if (e instanceof HttpError && NO_ROUTE.test(e.body)) throw new NoRouteError("aucune route de vente");
      throw e;
    }
  }
  /** Unités brutes de token reçues pour `sol`. */
  buy(mint: string, sol: number) { return this.quote(WSOL, mint, BigInt(Math.round(sol * 1e9))); }
  /** SOL reçus pour `raw` unités de token. */
  async sell(mint: string, raw: bigint) { return Number(await this.quote(mint, WSOL, raw)) / 1e9; }
}
