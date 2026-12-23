/** Bougies d'une minute pour le tableau de bord. Affichage seulement : le bot ne décide rien à partir d'ici. */
import { z } from "zod";
import { fetchJson, RateLimiter } from "./http.ts";

const MIN = 60_000, SPAN = 120, KEEP = 240, HISTORY_EVERY_MS = 90_000, MAX_TOKENS = 8;
/** [minute, ouverture, haut, bas, clôture, volume en $] */
export type Candle = [number, number, number, number, number, number];
export interface Mark { at: number; side: "buy" | "sell"; who: string; bot: boolean }
interface Token {
  pool: string | null; name: string; price: number; fdv: number | null; liquidity: number | null; volume24h: number | null;
  change5m: number | null; change1h: number | null; buys5m: number; sells5m: number; candles: Candle[]; historyAt: number;
}

const num = z.number().nullable().optional();
const Pairs = z.array(z.object({
  pairAddress: z.string(), baseToken: z.object({ address: z.string(), symbol: z.string() }), priceUsd: z.coerce.number().nullable().optional(),
  fdv: num, liquidity: z.object({ usd: num }).nullable().optional(), volume: z.object({ h24: num }).nullable().optional(),
  priceChange: z.object({ m5: num, h1: num }).nullable().optional(),
  txns: z.object({ m5: z.object({ buys: z.number(), sells: z.number() }).optional() }).nullable().optional(),
}));
const History = z.object({ data: z.object({ attributes: z.object({ ohlcv_list: z.array(z.array(z.number()).length(6)) }) }) });

/** Ajoute un prix vu en direct à la bougie de la minute en cours. */
export function addPrice(list: Candle[], price: number, at: number): Candle[] {
  const t = Math.floor(at / MIN) * MIN, last = list.at(-1);
  if (last && last[0] > t) return list;
  if (last?.[0] === t) return [...list.slice(0, -1), [t, last[1], Math.max(last[2], price), Math.min(last[3], price), price, last[5]]];
  const open = last?.[4] ?? price;
  return [...list, [t, open, Math.max(open, price), Math.min(open, price), price, 0] as Candle].slice(-KEEP);
}

/** L'historique remplace nos bougies, sauf la minute en cours où le direct est plus récent. */
export function mergeHistory(live: Candle[], past: Candle[], at: number): Candle[] {
  const now = Math.floor(at / MIN) * MIN, all = new Map(live.map((c) => [c[0], c]));
  for (const c of past) {
    const mine = all.get(c[0]);
    all.set(c[0], mine && c[0] >= now ? [c[0], c[1], Math.max(c[2], mine[2]), Math.min(c[3], mine[3]), mine[4], c[5]] : c);
  }
  return [...all.values()].sort((a, b) => a[0] - b[0]).slice(-KEEP);
}

/** Une minute sans échange n'a pas de bougie : on prolonge le dernier prix pour garder un axe de temps juste. */
export function fillGaps(list: Candle[], at: number, span = SPAN): Candle[] {
  const end = Math.floor(at / MIN) * MIN, start = end - (span - 1) * MIN, by = new Map(list.map((c) => [c[0], c]));
  let close = list.findLast((c) => c[0] < start)?.[4];
  const out: Candle[] = [];
  for (let t = start; t <= end; t += MIN) {
    const c = by.get(t);
    if (c) { out.push(c); close = c[4]; } else if (close !== undefined) out.push([t, close, close, close, close, 0]);
  }
  return out;
}

/** Partagé : la limite de GeckoTerminal vaut pour tous les réseaux ensemble. */
export const pastLimiter = new RateLimiter(6500);
/** Les adresses 0x s'écrivent avec ou sans majuscules ; celles de Solana, elles, y sont sensibles. */
const same = (a: string, b: string) => a === b || (a.startsWith("0x") && a.toLowerCase() === b.toLowerCase());

export class Charts {
  private tokens = new Map<string, Token>();
  private seen = new Map<string, { at: number; marks: Mark[] }>();
  private failing = new Set<string>();
  private log: (text: string) => void;
  private net: { dex: string; gecko: string };
  constructor(log: (text: string) => void, net = { dex: "solana", gecko: "solana" }) { this.log = log; this.net = net; }

  /** Un wallet suivi vient d'acheter ou de vendre ce token. */
  mark(mint: string, at: number, side: "buy" | "sell", who: string) {
    const s = this.seen.get(mint) ?? { at: 0, marks: [] };
    s.at = Math.max(s.at, at); s.marks = [...s.marks, { at, side, who, bot: false }].slice(-40);
    this.seen.set(mint, s);
    if (this.seen.size > 60) this.seen.delete([...this.seen].sort((a, b) => a[1].at - b[1].at)[0]![0]);
  }

  /** Positions d'abord, puis les tokens que tes wallets viennent de toucher, puis les derniers trades. */
  choose(positions: string[], traded: string[]): string[] {
    const recent = [...this.seen].sort((a, b) => b[1].at - a[1].at).map(([m]) => m);
    return [...new Set([...positions, ...recent, ...traded])].slice(0, MAX_TOKENS);
  }

  /** Prix de tous les tokens affichés, en une seule requête. */
  async prices(mints: string[], now = Date.now): Promise<void> {
    for (const m of this.tokens.keys()) if (!mints.includes(m)) this.tokens.delete(m);
    if (!mints.length) return;
    await this.quiet("Prix des charts", async () => {
      const pairs = Pairs.parse(await fetchJson("DexScreener", `https://api.dexscreener.com/tokens/v1/${this.net.dex}/${mints.join(",")}`));
      for (const mint of mints) {
        const p = pairs.filter((x) => same(x.baseToken.address, mint) && x.priceUsd).sort((a, b) => (b.liquidity?.usd ?? -1) - (a.liquidity?.usd ?? -1))[0];
        if (!p) continue;
        const old = this.tokens.get(mint), kept = old?.pool === p.pairAddress;
        this.tokens.set(mint, {
          pool: p.pairAddress, name: p.baseToken.symbol, price: p.priceUsd!, fdv: p.fdv ?? null, liquidity: p.liquidity?.usd ?? null, volume24h: p.volume?.h24 ?? null,
          change5m: p.priceChange?.m5 ?? null, change1h: p.priceChange?.h1 ?? null, buys5m: p.txns?.m5?.buys ?? 0, sells5m: p.txns?.m5?.sells ?? 0,
          candles: addPrice(old?.candles ?? [], p.priceUsd!, now()), historyAt: kept ? old!.historyAt : 0,
        });
      }
    });
  }

  /** Historique du token qui attend depuis le plus longtemps. Sans lui, le chart démarre juste plus court. */
  async history(mints: string[], now = Date.now): Promise<void> {
    const next = mints.map((m) => this.tokens.get(m)).filter((t) => t?.pool && now() - t.historyAt > HISTORY_EVERY_MS).sort((a, b) => a!.historyAt - b!.historyAt)[0];
    if (!next) return;
    next.historyAt = now();
    const pool = next.pool!;
    await this.quiet("Historique des charts", async () => {
      const raw = await fetchJson("GeckoTerminal", `https://api.geckoterminal.com/api/v2/networks/${this.net.gecko}/pools/${encodeURIComponent(pool)}/ohlcv/minute?aggregate=1&limit=${SPAN}&currency=usd`, {}, { limiter: pastLimiter });
      const past = History.parse(raw).data.attributes.ohlcv_list.map((c) => [c[0]! * 1000, ...c.slice(1)] as Candle);
      // Les prix ont pu avancer pendant la requête : on repart du token actuel.
      const t = [...this.tokens.values()].find((x) => x.pool === pool);
      if (t) t.candles = mergeHistory(t.candles, past, now());
    });
  }

  view(mints: string[], botMarks: (mint: string) => Mark[], now = Date.now()) {
    return mints.flatMap((mint) => {
      const t = this.tokens.get(mint);
      if (!t) return [];
      const { pool: _pool, historyAt: _at, candles, ...rest } = t;
      return [{ mint, ...rest, candles: fillGaps(candles, now), marks: [...(this.seen.get(mint)?.marks ?? []), ...botMarks(mint)] }];
    });
  }

  /** Une panne d'affichage est notée une fois, pas toutes les cinq secondes. */
  private async quiet(name: string, run: () => Promise<void>) {
    try { await run(); this.failing.delete(name); } catch (e) {
      if (!this.failing.has(name)) this.log(`${name} : ${(e as Error).message.split("\n")[0]}. Le bot continue.`);
      this.failing.add(name);
    }
  }
}
