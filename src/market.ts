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
  fdv: num, pairCreatedAt: num, priceChange: z.object({ m5: num }).nullable().optional(),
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
      volume24hUsd: p.volume?.h24 ?? null, createdAt: p.pairCreatedAt ?? null, change5m: p.priceChange?.m5 ?? null,
      links: [...(p.info?.websites ?? []), ...(p.info?.socials ?? [])].flatMap((l) => l.url ? [l.url] : []),
    }))
    .sort((a, b) => (b.liquidityUsd ?? -1) - (a.liquidityUsd ?? -1));
}

export const dexLimiter = new RateLimiter(250);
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
  private get host() { return this.key ? "api.jup.ag" : "lite-api.jup.ag"; }
  private get headers(): Record<string, string> { return this.key ? { "x-api-key": this.key } : {}; }
  private async fullQuote(input: string, output: string, amount: bigint, slippageBps: number) {
    const q = new URLSearchParams({ inputMint: input, outputMint: output, amount: String(amount), slippageBps: String(slippageBps) });
    try {
      const raw = await fetchJson("Jupiter", `https://${this.host}/swap/v1/quote?${q}`, { headers: this.headers }, { limiter: this.limiter });
      return { raw, out: BigInt(z.object({ outAmount: z.string().regex(/^\d+$/) }).parse(raw).outAmount) };
    } catch (e) {
      if (e instanceof HttpError && NO_ROUTE.test(e.body)) throw new NoRouteError("aucune route de vente");
      throw e;
    }
  }
  private async quote(input: string, output: string, amount: bigint) { return (await this.fullQuote(input, output, amount, 500)).out; }
  /** Transaction prête à signer. Rien n'est envoyé ici. */
  async swap(side: "buy" | "sell", mint: string, amount: bigint, slippageBps: number, owner: string, maxPriorityLamports: number) {
    const { raw } = side === "buy" ? await this.fullQuote(WSOL, mint, amount, slippageBps) : await this.fullQuote(mint, WSOL, amount, slippageBps);
    const r = z.object({ swapTransaction: z.string(), lastValidBlockHeight: z.number() }).parse(await fetchJson("Jupiter swap", `https://${this.host}/swap/v1/swap`, {
      method: "POST", headers: { "content-type": "application/json", ...this.headers },
      body: JSON.stringify({
        quoteResponse: raw, userPublicKey: owner, wrapAndUnwrapSol: true, dynamicComputeUnitLimit: true,
        prioritizationFeeLamports: { priorityLevelWithMaxLamports: { maxLamports: maxPriorityLamports, priorityLevel: "high" } },
      }),
    }, { limiter: this.limiter }));
    return { transaction: r.swapTransaction, lastValidBlockHeight: r.lastValidBlockHeight };
  }
  /** Tokens dont l'adresse, le nom ou le symbole correspond. */
  tokens(query: string) {
    return fetchJson("Jupiter tokens", `https://${this.host}/tokens/v2/search?query=${encodeURIComponent(query)}`, { headers: this.headers }, { limiter: this.limiter });
  }
  /** Unités brutes de token reçues pour `sol`. */
  buy(mint: string, sol: number) { return this.quote(WSOL, mint, BigInt(Math.round(sol * 1e9))); }
  /** SOL reçus pour `raw` unités de token. */
  async sell(mint: string, raw: bigint) { return Number(await this.quote(mint, WSOL, raw)) / 1e9; }
}
