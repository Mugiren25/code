/** Prix réels de Yahoo Finance. Les contrats à terme (or, argent, pétrole, Nasdaq) ont environ 10 minutes de retard. */
import { fetchJson, RateLimiter } from "../http.ts";

export interface Candle { t: number; o: number; h: number; l: number; c: number; v: number }
export type Group = "matières" | "crypto" | "forex" | "indice";
export interface Market {
  id: string; name: string; yahoo: string; group: Group; digits: number;
  /** Écart achat/vente estimé, en % du prix. */
  spreadPct: number;
  /** Levier maximum d'un compte de particulier en Europe. */
  leverage: number;
  /** Frais de nuit estimés, en % de la position par an, à l'achat comme à la vente. */
  yearlyPct: number;
}

export const MARKETS: Market[] = [
  { id: "or", name: "Or", yahoo: "GC=F", group: "matières", digits: 1, spreadPct: 0.015, leverage: 20, yearlyPct: 6 },
  { id: "argent", name: "Argent (métal)", yahoo: "SI=F", group: "matières", digits: 3, spreadPct: 0.08, leverage: 10, yearlyPct: 6 },
  { id: "petrole", name: "Pétrole", yahoo: "CL=F", group: "matières", digits: 2, spreadPct: 0.05, leverage: 10, yearlyPct: 6 },
  { id: "btc", name: "Bitcoin", yahoo: "BTC-USD", group: "crypto", digits: 0, spreadPct: 0.1, leverage: 2, yearlyPct: 20 },
  { id: "eth", name: "Ethereum", yahoo: "ETH-USD", group: "crypto", digits: 1, spreadPct: 0.15, leverage: 2, yearlyPct: 20 },
  { id: "sol", name: "Solana", yahoo: "SOL-USD", group: "crypto", digits: 2, spreadPct: 0.4, leverage: 2, yearlyPct: 20 },
  { id: "eurusd", name: "EUR/USD", yahoo: "EURUSD=X", group: "forex", digits: 5, spreadPct: 0.007, leverage: 30, yearlyPct: 3 },
  { id: "gbpusd", name: "GBP/USD", yahoo: "GBPUSD=X", group: "forex", digits: 5, spreadPct: 0.011, leverage: 30, yearlyPct: 3 },
  { id: "usdjpy", name: "USD/JPY", yahoo: "JPY=X", group: "forex", digits: 3, spreadPct: 0.008, leverage: 30, yearlyPct: 3 },
  { id: "nasdaq", name: "Nasdaq", yahoo: "NQ=F", group: "indice", digits: 1, spreadPct: 0.008, leverage: 20, yearlyPct: 6 },
];
export const marketOf = (id: string) => MARKETS.find((m) => m.id === id)!;

export const HOUR = 3_600_000;
/** Au-delà, un prix ou une bougie n'est plus assez récent pour décider. */
export const FRESH_MS = 25 * 60_000;
export const INTERVALS = { "1m": 60_000, "5m": 300_000, "1h": HOUR } as const;
export type Interval = keyof typeof INTERVALS;
/** `current` = bougie pas encore terminée : pour l'affichage seulement, jamais pour décider. */
export interface Chart { candles: Candle[]; price: number; at: number; current?: Candle | null }

/** Nettoie la réponse : heures alignées, trous retirés, bougie encore en cours retirée. `shift` décale les heures avant de les aligner. */
export function parseChart(raw: unknown, size: number, shift = 0): Chart {
  const r = (raw as any)?.chart?.result?.[0], q = r?.indicators?.quote?.[0], price = r?.meta?.regularMarketPrice, at = r?.meta?.regularMarketTime * 1000;
  if (!(price > 0) || !(at > 0)) throw new Error("Yahoo : prix absent");
  const by = new Map<number, Candle>();
  (r.timestamp ?? []).forEach((s: number, i: number) => {
    const o = q?.open?.[i], h = q?.high?.[i], l = q?.low?.[i], c = q?.close?.[i];
    if (!(o > 0 && h > 0 && l > 0 && c > 0)) return;
    const t = Math.floor((s * 1000 + shift) / size) * size, v = q.volume?.[i] || 0, had = by.get(t);
    by.set(t, had
      ? { t, o: had.o, h: Math.max(had.h, h, o, c), l: Math.min(had.l, l, o, c), c, v: had.v + v }
      : { t, o, h: Math.max(h, o, c), l: Math.min(l, o, c), c, v });
  });
  const all = [...by.values()].sort((a, b) => a.t - b.t);
  const last = all.at(-1);
  return { candles: all.filter((x) => x.t + size <= at), price, at, current: last && last.t + size > at ? last : null };
}

/** Regroupe des bougies en bougies plus longues. */
export function group(c: Candle[], size: number): Candle[] {
  const out: Candle[] = [];
  for (const b of c) {
    const t = Math.floor(b.t / size) * size, p = out.at(-1);
    if (p?.t === t) { p.h = Math.max(p.h, b.h); p.l = Math.min(p.l, b.l); p.c = b.c; p.v += b.v; } else out.push({ ...b, t });
  }
  return out;
}

/** Au-delà de cet écart d'une bougie à l'autre, en %, le prix est suspect. */
export const SUSPECT: Record<Group, number> = { "forex": 8, "indice": 20, "matières": 30, "crypto": 35 };
/** Retire les prix aberrants : une bougie très loin de la précédente, que la suivante ne confirme pas. */
export function despike(c: Candle[], limitPct: number): Candle[] {
  const out: Candle[] = [], far = (x: number, ref: number) => Math.abs(x / ref - 1) * 100 > limitPct;
  c.forEach((b, i) => {
    const p = out.at(-1)?.c, next = c[i + 1];
    if (p !== undefined && [b.o, b.h, b.l, b.c].some((x) => far(x, p)) && (!next || !far(next.c, p))) return;
    out.push(b);
  });
  return out;
}

/** Ajoute les nouvelles bougies à celles déjà connues. */
export function merge(old: Candle[], fresh: Candle[]): Candle[] {
  const first = fresh[0]?.t;
  if (first === undefined) return old;
  return [...old.filter((c) => c.t < first), ...fresh];
}

export interface Quote { price: number; at: number }
/** Derniers prix de tous les marchés reçus, par marché. */
export function parseQuotes(raw: unknown): Map<string, Quote> {
  const list = (raw as any)?.spark?.result, out = new Map<string, Quote>();
  for (const r of Array.isArray(list) ? list : []) {
    const m = MARKETS.find((x) => x.yahoo === r?.symbol), meta = r?.response?.[0]?.meta, price = meta?.regularMarketPrice, at = meta?.regularMarketTime * 1000;
    if (m && price > 0 && at > 0) out.set(m.id, { price, at });
  }
  if (!out.size) throw new Error("Yahoo : aucun prix reçu");
  return out;
}

const limiter = new RateLimiter(250);
/** Les prix de tous les marchés en une seule demande. */
export const fetchQuotes = async () => parseQuotes(await fetchJson("Yahoo, tous les prix",
  `https://query1.finance.yahoo.com/v7/finance/spark?symbols=${MARKETS.map((m) => encodeURIComponent(m.yahoo)).join(",")}&range=1d&interval=1d`,
  { headers: { "user-agent": "Mozilla/5.0" } }, { timeoutMs: 15_000, limiter }));
export type Fetcher = (m: Market, interval: Interval, range: string) => Promise<Chart>;
export const fetchChart: Fetcher = async (m, interval, range) => parseChart(await fetchJson(`Yahoo ${m.name}`,
  `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(m.yahoo)}?interval=${interval}&range=${range}`,
  { headers: { "user-agent": "Mozilla/5.0" } }, { timeoutMs: 20_000, limiter }), INTERVALS[interval]);
