/** Les deux bots de la vidéo de TradeIQ. Une bougie d'élan ouvre le trade, une bougie d'élan dans l'autre sens le ferme, et le stop ne bouge jamais.
 * Ces règles sont fixes : le bot ne les change pas lui-même. Voir docs/superpowers/specs/2026-12-28-bot-elan-design.md. */
import { prepare, type Series } from "./analysis.ts";
import { daily, DAY, group, HOUR, MARKETS, type Candle, type Group } from "./data.ts";
import { num } from "./text.ts";
import type { Signal } from "./trade.ts";

export type BotId = "4h" | "1h";
export interface Rules {
  id: BotId; name: string;
  /** Durée d'une bougie. */
  size: number;
  /** Distance du stop, en ATR. */
  stopAtr: number;
  /** Vrai si le bot peut aussi parier sur une baisse. */
  both: boolean;
  markets: string[];
}
/** Les 5 marchés sur lesquels la vidéo a réglé ses bots, avant de regarder les autres. */
export const FIVE = ["btc", "eth", "sol", "or", "eurusd"];
/** Le bot 4 h suit aussi d'autres marchés, sauf le forex, que l'auteur de la vidéo déconseille en 4 h. Le bot 1 h perd hors de ces 5 marchés. Mesures dans le document cité plus haut. */
export const RULES: Rules[] = [
  { id: "4h", name: "Bot 4 h", size: 4 * HOUR, stopAtr: 1.5, both: false, markets: MARKETS.filter((m) => m.group !== "forex").map((m) => m.id) },
  { id: "1h", name: "Bot 1 h", size: HOUR, stopAtr: 3, both: true, markets: FIVE },
];
/** Méthodes de l'ancienne version, pour l'historique des trades. */
const OLD: Record<string, string> = { tendance: "Suivre la tendance", cassure: "Cassure", retour: "Retour à la moyenne", elan: "Suivre l'élan", retournement: "Retournement" };
export const nameOf = (method: string) => RULES.find((r) => r.id === method)?.name ?? OLD[method] ?? method;
/** Bougie d'élan : au moins 2 ATR de haut en bas, fermée dans le quart du bout, au-delà des 20 bougies d'avant. */
export const BIG = 2, PART = 0.25, ZONE = 20;
/** Volume demandé au bot 1 h, comparé à la moyenne des 20 bougies d'avant, comme dans le script de l'auteur. */
export const VOLUME = 1.5;
/** Tendance : 200 bougies pour le bot 4 h, 50 journées terminées pour le bot 1 h. */
const LONG = 200, DAYS = 50;

/** Bougies terminées d'un marché pour un bot. Chaque valeur à l'indice i n'utilise que les bougies 0 à i. */
export interface Wave {
  c: Candle[]; atr: Float64Array;
  /** Bougie d'élan : 1 verte, −1 rouge, 0 aucune. */
  sign: Int8Array;
  /** Plus haut et plus bas des 20 bougies d'avant. */
  high: Float64Array; low: Float64Array;
  /** Moyenne qui donne la tendance. NaN tant qu'elle manque de recul. */
  trend: Float64Array;
  /** Volume divisé par sa moyenne. NaN s'il est inconnu. */
  volume: Float64Array;
}

/** `hours` = bougies d'une heure, `upTo` = heure jusqu'à laquelle tous les prix sont connus : une bougie qui finit après ne compte pas. */
export function wave(r: Rules, hours: Series, kind: Group, upTo: number): Wave {
  const all = r.size === HOUR ? hours : prepare(group(hours.c, r.size)); let n = all.c.length;
  while (n && all.c[n - 1]!.t + r.size > upTo) n--;
  const c = all.c.slice(0, n), atr = all.atr.slice(0, n), sign = new Int8Array(n), high = new Float64Array(n).fill(NaN), low = new Float64Array(n).fill(NaN), volume = new Float64Array(n).fill(NaN);
  for (let i = ZONE; i < n; i++) {
    let hi = -Infinity, lo = Infinity, v = 0;
    for (let k = i - ZONE; k < i; k++) { const b = c[k]!; if (b.h > hi) hi = b.h; if (b.l < lo) lo = b.l; v += b.v; }
    const b = c[i]!, range = b.h - b.l;
    high[i] = hi; low[i] = lo; if (v > 0 && b.v > 0) volume[i] = b.v / (v / ZONE);
    if (!(range > 0) || range < BIG * atr[i - 1]!) continue;
    if ((b.h - b.c) / range <= PART && b.c > hi) sign[i] = 1;
    else if ((b.c - b.l) / range <= PART && b.c < lo) sign[i] = -1;
  }
  return { c, atr, sign, high, low, volume, trend: r.size === HOUR ? byDay(c, kind) : all.ema200.slice(0, n).map((x, i) => (i < LONG ? NaN : x)) };
}
/** Moyenne des 50 dernières journées terminées, à chaque heure. La journée en cours ne compte pas : rien ne se redessine. */
function byDay(c: Candle[], kind: Group): Float64Array {
  // Les cryptos changent de jour à minuit UTC, les autres marchés pendant leur pause de 22 h UTC.
  const days = kind === "crypto" ? group(c, DAY) : daily(c, kind), mean = prepare(days).ema50, out = new Float64Array(c.length).fill(NaN);
  for (let i = 0, d = 0; i < c.length; i++) { while (days[d + 1] && days[d + 1]!.t <= c[i]!.t) d++; if (d >= DAYS) out[i] = mean[d - 1]!; }
  return out;
}

/** Une bougie d'élan, et ce qui empêche d'ouvrir un trade. Rien dans `missing` : le trade s'ouvre au prochain prix. */
export interface Look { dir: 1 | -1; missing: string[] }
/** Lit la bougie `i`. null si ce n'est pas une bougie d'élan. */
export function look(r: Rules, w: Wave, i: number): Look | null {
  const dir = w.sign[i] as 1 | -1 | 0 | undefined, b = w.c[i], missing: string[] = [];
  if (!dir || !b) return null;
  if (dir < 0 && !r.both) missing.push("ce bot ne parie jamais sur une baisse");
  if (!(dir * (b.c - w.trend[i]!) > 0)) missing.push(r.size === HOUR ? "contre la tendance des 50 dernières journées" : "sous la moyenne des 200 dernières bougies");
  if (r.size === HOUR) {
    if ([0, 6].includes(new Date(b.t).getUTCDay())) missing.push("pas d'entrée le week-end");
    const v = w.volume[i]!;
    if (!(v >= VOLUME)) missing.push(Number.isNaN(v) ? "volume inconnu" : `volume trop faible (${num(v, 1)} fois la moyenne, il en faut ${num(VOLUME, 1)})`);
  }
  return { dir, missing };
}
/** Ordre à passer au prochain prix, pour la bougie d'élan `i`. */
export function order(r: Rules, w: Wave, i: number, digits: number): Signal {
  const b = w.c[i]!, dir = w.sign[i] as 1 | -1, size = num((b.h - b.l) / w.atr[i - 1]!, 1);
  return {
    method: r.id, dir, stopDist: r.stopAtr * w.atr[i]!, legs: [{ offset: 0 }],
    reason: `Bougie d'élan ${dir > 0 ? "verte" : "rouge"}, ${size} fois le mouvement moyen, fermée à ${num(b.c, digits)}, ${dir > 0 ? "au-dessus du plus haut" : "sous le plus bas"} des ${ZONE} bougies d'avant (${num((dir > 0 ? w.high : w.low)[i]!, digits)})`,
  };
}
