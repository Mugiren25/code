/** Mesures et type de marché. Chaque valeur à l'indice i n'utilise que les bougies 0 à i. */
import type { Candle } from "./data.ts";

export type Regime = "hausse" | "baisse" | "stagne" | "violent";
export const REGIMES: Regime[] = ["hausse", "baisse", "stagne", "violent"];
export interface Series { c: Candle[]; atr: Float64Array; ema20: Float64Array; ema50: Float64Array; ema200: Float64Array; adx: Float64Array; rsi: Float64Array; mean: Float64Array; sd: Float64Array; regime: Regime[] }

/** Bougies nécessaires avant le premier signal. */
export const WARMUP = 210;
/** Mouvement violent : au moins ce nombre d'ATR en 6 bougies. */
export const VIOLENT_ATR = 4.5;

function ema(c: Candle[], n: number) {
  const out = new Float64Array(c.length), k = 2 / (n + 1);
  c.forEach((x, i) => { out[i] = i ? out[i - 1]! + k * (x.c - out[i - 1]!) : x.c; });
  return out;
}

export function prepare(c: Candle[]): Series {
  const n = c.length, atr = new Float64Array(n), adx = new Float64Array(n), rsi = new Float64Array(n).fill(50), mean = new Float64Array(n), sd = new Float64Array(n);
  const ema20 = ema(c, 20), ema50 = ema(c, 50), ema200 = ema(c, 200), regime: Regime[] = new Array(n).fill("stagne");
  let up = 0, down = 0, gain = 0, loss = 0, sum = 0, sq = 0;
  const base = c[0]?.c ?? 0, k = 1 / 14; // on retire `base` pour garder la précision des écarts
  for (let i = 0; i < n; i++) {
    const x = c[i]!, p = c[i - 1], y = x.c - base;
    sum += y; sq += y * y;
    if (i >= 20) { const z = c[i - 20]!.c - base; sum -= z; sq -= z * z; }
    const m = Math.min(i + 1, 20);
    mean[i] = base + sum / m; sd[i] = Math.sqrt(Math.max(0, sq / m - (sum / m) ** 2));
    if (!p) { atr[i] = x.h - x.l; continue; }
    atr[i] = atr[i - 1]! + k * (Math.max(x.h, p.c) - Math.min(x.l, p.c) - atr[i - 1]!);
    const u = x.h - p.h, d = p.l - x.l;
    up += k * ((u > d && u > 0 ? u : 0) - up); down += k * ((d > u && d > 0 ? d : 0) - down);
    adx[i] = adx[i - 1]! + k * ((up + down ? (100 * Math.abs(up - down)) / (up + down) : 0) - adx[i - 1]!);
    gain += k * (Math.max(0, x.c - p.c) - gain); loss += k * (Math.max(0, p.c - x.c) - loss);
    rsi[i] = gain + loss ? (100 * gain) / (gain + loss) : 50;
    if (i < 14) continue;
    if (Math.abs(x.c - c[i - 6]!.c) >= VIOLENT_ATR * atr[i - 6]!) regime[i] = "violent";
    else if (adx[i]! >= 20 && ema50[i]! > ema200[i]! && x.c > ema200[i]!) regime[i] = "hausse";
    else if (adx[i]! >= 20 && ema50[i]! < ema200[i]! && x.c < ema200[i]!) regime[i] = "baisse";
  }
  return { c, atr, ema20, ema50, ema200, adx, rsi, mean, sd, regime };
}

/** Zone de prix la plus échangée sur les 120 dernières bougies. null si les volumes manquent (forex, cryptos). */
export function busiest(c: Candle[]): { from: number; to: number } | null {
  const last = c.slice(-120), lo = Math.min(...last.map((x) => x.l)), hi = Math.max(...last.map((x) => x.h)), bins = new Float64Array(24), w = (hi - lo) / 24;
  // Yahoo n'a pas de volume pour le forex, et une heure sur deux seulement pour les cryptos : la zone serait fausse.
  if (!(w > 0) || last.length < 40 || last.filter((x) => x.v > 0).length < 0.85 * last.length) return null;
  for (const x of last) bins[Math.min(23, Math.floor(((x.h + x.l + x.c) / 3 - lo) / w))]! += x.v;
  const best = bins.indexOf(Math.max(...bins));
  return { from: lo + best * w, to: lo + (best + 1) * w };
}
