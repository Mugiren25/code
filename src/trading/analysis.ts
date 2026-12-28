/** Mesures communes aux deux comptes. Chaque valeur à l'indice i n'utilise que les bougies 0 à i. */
import type { Candle } from "./data.ts";

export interface Series { c: Candle[]; atr: Float64Array; ema50: Float64Array; ema200: Float64Array }

/** Moyenne mobile exponentielle des prix de fin de bougie. */
function ema(c: Candle[], n: number) {
  const out = new Float64Array(c.length), k = 2 / (n + 1);
  c.forEach((x, i) => { out[i] = i ? out[i - 1]! + k * (x.c - out[i - 1]!) : x.c; });
  return out;
}

/** `atr` = mouvement habituel d'une bougie, écart avec la bougie d'avant compris, sur 14 bougies. */
export function prepare(c: Candle[]): Series {
  const atr = new Float64Array(c.length);
  c.forEach((x, i) => { const p = c[i - 1]; atr[i] = p ? atr[i - 1]! + (1 / 14) * (Math.max(x.h, p.c) - Math.min(x.l, p.c) - atr[i - 1]!) : x.h - x.l; });
  return { c, atr, ema50: ema(c, 50), ema200: ema(c, 200) };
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
