/** Vrais prix. Les cryptos viennent de Deribit, tout le reste de Yahoo Finance, où les contrats à terme (métaux, pétrole, indices) ont environ 10 minutes de retard. */
import { fetchJson, RateLimiter } from "../http.ts";

export interface Candle { t: number; o: number; h: number; l: number; c: number; v: number }
export type Group = "matières" | "crypto" | "forex" | "indice";
export interface Market {
  id: string; name: string; yahoo: string; group: Group; digits: number;
  /** Cryptos : contrat suivi chez Deribit, et paire de Kraken pour les volumes de secours. */
  deribit?: string; kraken?: string;
  /** Contrat à terme qui donne le volume, quand Yahoo n'en a pas pour ce marché. */
  volume?: string;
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
  { id: "btc", name: "Bitcoin", yahoo: "BTC-USD", deribit: "BTC-PERPETUAL", kraken: "XBTUSD", group: "crypto", digits: 0, spreadPct: 0.1, leverage: 2, yearlyPct: 20 },
  { id: "eth", name: "Ethereum", yahoo: "ETH-USD", deribit: "ETH-PERPETUAL", kraken: "ETHUSD", group: "crypto", digits: 1, spreadPct: 0.15, leverage: 2, yearlyPct: 20 },
  { id: "sol", name: "Solana", yahoo: "SOL-USD", deribit: "SOL_USDC-PERPETUAL", kraken: "SOLUSD", group: "crypto", digits: 2, spreadPct: 0.4, leverage: 2, yearlyPct: 20 },
  { id: "eurusd", name: "EUR/USD", yahoo: "EURUSD=X", volume: "6E=F", group: "forex", digits: 5, spreadPct: 0.007, leverage: 30, yearlyPct: 3 },
  { id: "gbpusd", name: "GBP/USD", yahoo: "GBPUSD=X", group: "forex", digits: 5, spreadPct: 0.011, leverage: 30, yearlyPct: 3 },
  { id: "usdjpy", name: "USD/JPY", yahoo: "JPY=X", group: "forex", digits: 3, spreadPct: 0.008, leverage: 30, yearlyPct: 3 },
  { id: "nasdaq", name: "Nasdaq", yahoo: "NQ=F", group: "indice", digits: 1, spreadPct: 0.008, leverage: 20, yearlyPct: 6 },
  { id: "sp500", name: "S&P 500", yahoo: "ES=F", group: "indice", digits: 1, spreadPct: 0.008, leverage: 20, yearlyPct: 6 },
];
export const marketOf = (id: string) => MARKETS.find((m) => m.id === id)!;

export const HOUR = 3_600_000, DAY = 24 * HOUR;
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

/** Réunit les pages de Deribit. Un contrat pas encore créé donne une page vide. */
export function parseDeribit(pages: unknown[], size: number): Chart {
  const by = new Map<number, Candle>(); let server = 0;
  for (const p of pages as any[]) {
    const r = p?.result;
    server = Math.max(server, Math.floor(p?.usOut / 1000) || 0);
    if (r?.status !== "ok") continue;
    r.ticks.forEach((t: number, i: number) => { const [o, h, l, c] = [r.open[i], r.high[i], r.low[i], r.close[i]]; if (o > 0 && h > 0 && l > 0 && c > 0) by.set(t, { t, o, h: Math.max(h, o, c), l: Math.min(l, o, c), c, v: r.volume[i] || 0 }); });
  }
  const all = [...by.values()].sort((a, b) => a.t - b.t), last = all.at(-1), at = last ? Math.min(server, last.t + size) : 0;
  if (!last || !(at > 0)) throw new Error("Deribit : prix absent");
  return { candles: all.filter((x) => x.t + size <= at), price: last.c, at, current: last.t + size > at ? last : null };
}

/** Donne à des heures le volume d'un contrat à terme. Ce contrat arrive 10 minutes en retard : une heure ne compte que lorsqu'il l'a finie lui aussi, sauf s'il est fermé. */
export function withVolume(spot: Chart, future: Chart): Chart {
  const at = spot.at - future.at >= 20 * 60_000 ? spot.at : Math.min(spot.at, future.at), volumes = new Map([...future.candles, ...(future.current ? [future.current] : [])].map((b) => [b.t, b.v]));
  return { ...spot, at, candles: spot.candles.filter((b) => b.t + HOUR <= at).map((b) => ({ ...b, v: volumes.get(b.t) ?? 0 })) };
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

/** Regroupe des bougies d'une heure en journées de marché, de 22 h à 22 h UTC : cette heure tombe dans la pause quotidienne des marchés américains, été comme hiver. Les heures du week-end comptent avec lundi, sauf pour les cryptos. */
export function daily(c: Candle[], group: Group): Candle[] {
  const out: Candle[] = [];
  for (const b of c) {
    let t = Math.floor((b.t + 2 * HOUR) / DAY) * DAY - 2 * HOUR;
    const end = new Date(t + DAY).getUTCDay();
    if (group !== "crypto" && (end === 6 || end === 0)) t += (end === 6 ? 2 : 1) * DAY;
    const p = out.at(-1);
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

const yahoo = new RateLimiter(250), deribit = new RateLimiter(100), UA = { headers: { "user-agent": "Mozilla/5.0" } };
const askDeribit = (m: Market, path: string) => fetchJson(`Deribit ${m.name}`, `https://www.deribit.com/api/v2/public/${path}`, {}, { timeoutMs: 8_000, limiter: deribit });
/** Derniers prix de tous les marchés : Deribit pour les cryptos, une seule demande à Yahoo pour le reste. L'un peut tomber en panne sans l'autre. */
export async function fetchQuotes(): Promise<Map<string, Quote>> {
  const coins = MARKETS.filter((m) => m.deribit), symbols = MARKETS.map((m) => encodeURIComponent(m.yahoo)).join(",");
  const [all, ...own] = await Promise.allSettled([
    fetchJson("Yahoo, tous les prix", `https://query1.finance.yahoo.com/v7/finance/spark?symbols=${symbols}&range=1d&interval=1d`, UA, { timeoutMs: 15_000, limiter: yahoo }).then(parseQuotes),
    ...coins.map((m) => askDeribit(m, `ticker?instrument_name=${m.deribit}`).then((x): Quote => { const r = (x as any)?.result; if (!(r?.last_price > 0 && r.timestamp > 0)) throw new Error("Deribit : prix absent"); return { price: r.last_price, at: r.timestamp }; })),
  ] as const);
  const out = all.status === "fulfilled" ? all.value : new Map<string, Quote>();
  own.forEach((x, i) => { if (x.status === "fulfilled") out.set(coins[i]!.id, x.value as Quote); });
  if (!out.size && all.status === "rejected") throw all.reason;
  return out;
}

/** `range` : 1d, 5d, 1mo, 730d, ou « max » = tout ce que la source donne. */
export type Fetcher = (m: Market, interval: Interval, range: string) => Promise<Chart>;
/** Début des prix gardés, et bougies par demande (5000 au plus chez Deribit). */
const SINCE = Date.UTC(2020, 0, 1), PAGE = 4900, DAYS: Record<string, number> = { "1d": 1, "5d": 5, "1mo": 31, "730d": 730 };
async function coin(m: Market, interval: Interval, range: string): Promise<Chart> {
  const size = INTERVALS[interval], now = Date.now(), pages: Promise<unknown>[] = [];
  for (let from = range === "max" ? SINCE : now - (DAYS[range] ?? 5) * DAY; from < now; from += PAGE * size) pages.push(askDeribit(m, `get_tradingview_chart_data?instrument_name=${m.deribit}&start_timestamp=${from}&end_timestamp=${from + PAGE * size}&resolution=${size / 60_000}`));
  return parseDeribit(await Promise.all(pages), size);
}
const chart = async (name: string, symbol: string, interval: Interval, range: string) => parseChart(await fetchJson(`Yahoo ${name}`,
  `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=${interval}&range=${range === "max" ? "730d" : range}`, UA, { timeoutMs: 20_000, limiter: yahoo }), INTERVALS[interval]);
/** Volumes des 30 derniers jours, heure par heure. Vide si Kraken ne répond pas. */
async function krakenVolumes(m: Market): Promise<Map<number, number>> {
  try {
    const r = (await fetchJson(`Kraken ${m.name}`, `https://api.kraken.com/0/public/OHLC?pair=${m.kraken}&interval=60`, UA, { timeoutMs: 8_000 }) as any)?.result ?? {}, rows = r[Object.keys(r).find((k) => k !== "last") ?? ""];
    return new Map((Array.isArray(rows) ? rows : []).map((x: any[]) => [x[0] * 1000, Number(x[6]) || 0]));
  } catch { return new Map(); }
}
export const fetchChart: Fetcher = async (m, interval, range) => {
  if (m.deribit) try { return await coin(m, interval, range); } catch { /* Yahoo prend le relais */ }
  const c = await chart(m.name, m.yahoo, interval, range);
  if (interval !== "1h") return c;
  if (m.deribit) { // Yahoo n'a le volume des cryptos qu'une heure sur deux
    const volumes = await krakenVolumes(m);
    return { ...c, candles: c.candles.map((b) => ({ ...b, v: volumes.get(b.t) ?? 0 })) };
  }
  // Sans ce contrat, le volume reste à zéro : le bot 1 h le dit et n'entre pas.
  const future = m.volume ? await chart(`${m.name}, volume`, m.volume, interval, range).catch(() => null) : null;
  return future ? withVolume(c, future) : c;
};
