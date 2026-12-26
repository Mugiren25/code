/** Vie d'un trade. Le même code sert au test sur le passé et au compte démo. Tout est compté en R : 1 R = la perte prévue au stop, frais compris. */
import type { Regime } from "./analysis.ts";
import type { Candle, Market } from "./data.ts";
import type { MethodId } from "./methods.ts";

export interface Signal {
  method: MethodId; dir: 1 | -1; regime: Regime; reason: string;
  stopDist: number; holdHours: number;
  /** Entrées : décalage contre nous par rapport au prix (0 = tout de suite) et objectif, en multiples de `stopDist`. */
  legs: { offset: number; target: number }[];
}
export type Why = "stop" | "objectif" | "temps" | "fermé à la main";
export interface Leg { state: "attend" | "ouvert" | "fini" | "annulé"; price: number; target: number; share: number; risk: number; filledAt?: number; exit?: number; exitAt?: number; r: number }
export interface Trade {
  id: string; market: string; method: MethodId; dir: 1 | -1; regime: Regime; reason: string;
  openedAt: number; deadline: number; entry: number; stop: number; legs: Leg[];
  /** Meilleur et pire moment, en part de la distance au stop. */
  best: number; worst: number;
  /** Début de la dernière bougie déjà comptée. */
  seen: number;
  r: number; closedAt?: number; why?: Why;
}
export type Mistake = "stop trop serré" | "faux signal" | "gain rendu" | "mauvais type de marché" | "temps écoulé" | "perte normale";

/** Coût d'un passage d'ordre : demi-écart, plus un quart d'écart de glissement. */
export const costOf = (m: Market) => (m.spreadPct / 100) * 0.75;

export function openTrade(s: Signal, m: Market, price: number, at: number): Trade {
  const cost = price * costOf(m), stop = price - s.dir * s.stopDist;
  return {
    id: `${m.id}-${at}`, market: m.id, method: s.method, dir: s.dir, regime: s.regime, reason: s.reason, openedAt: at, deadline: at + s.holdHours * 3_600_000,
    entry: price, stop, best: 0, worst: 0, seen: at - 1, r: 0,
    legs: s.legs.map((l) => {
      const p = price - s.dir * l.offset * s.stopDist;
      return { state: l.offset ? "attend" : "ouvert", price: p, target: price + s.dir * l.target * s.stopDist, share: 1 / s.legs.length, risk: Math.abs(p - stop) + 2 * cost, ...(l.offset ? {} : { filledAt: at }), r: 0 };
    }),
  };
}

const legR = (t: Trade, l: Leg, m: Market, exit: number, at: number) => {
  const nights = (Math.max(0, at - l.filledAt!) / 86_400_000) * (m.yearlyPct / 36_500) * l.price;
  return (l.share * (t.dir * (exit - l.price) - 2 * t.entry * costOf(m) - nights)) / l.risk;
};
function leave(t: Trade, l: Leg, m: Market, exit: number, at: number, why: Why) {
  l.state = "fini"; l.exit = exit; l.exitAt = at; l.r = legR(t, l, m, exit, at); t.why = why;
}
function settle(t: Trade, at: number) {
  if (t.legs.some((l) => l.state === "ouvert")) return;
  for (const l of t.legs) if (l.state === "attend") l.state = "annulé";
  t.r = t.legs.reduce((a, l) => a + l.r, 0); t.closedAt = at;
}
export function closeNow(t: Trade, m: Market, price: number, at: number, why: Why = "fermé à la main") {
  for (const l of t.legs) if (l.state === "ouvert") leave(t, l, m, price, at, why);
  settle(t, at);
}

/** Avance d'une bougie. En cas de doute dans une même bougie, le stop passe avant l'objectif. */
export function step(t: Trade, m: Market, b: Candle, size: number) {
  if (t.closedAt !== undefined || b.t <= t.seen) return;
  t.seen = b.t;
  const { dir } = t, end = b.t + size, dist = Math.abs(t.entry - t.stop), low = dir > 0 ? b.l : b.h, high = dir > 0 ? b.h : b.l;
  t.worst = Math.min(t.worst, (dir * (low - t.entry)) / dist);
  if (dir * (b.o - t.stop) <= 0) return closeNow(t, m, b.o, b.t, "stop"); // trou de prix : on sort à l'ouverture, plus bas que prévu
  const old = t.legs.filter((l) => l.state === "ouvert");
  for (const l of t.legs) if (l.state === "attend" && dir * (low - l.price) <= 0) { l.state = "ouvert"; l.filledAt = b.t; }
  if (dir * (low - t.stop) <= 0) return closeNow(t, m, t.stop, end, "stop");
  t.best = Math.max(t.best, (dir * (high - t.entry)) / dist);
  for (const l of old) {
    if (dir * (high - l.target) < 0) continue;
    leave(t, l, m, l.target, end, "objectif");
    for (const w of t.legs) if (w.state === "attend") w.state = "annulé";
  }
  if (end >= t.deadline && t.legs.some((l) => l.state === "ouvert")) return closeNow(t, m, b.c, end, "temps");
  settle(t, end);
}

/** Résultat si on fermait maintenant. */
export const openR = (t: Trade, m: Market, price: number, at: number) => t.legs.reduce((a, l) => a + (l.state === "ouvert" ? legR(t, l, m, price, at) : l.r), 0);
/** Taille de la position ouverte et à venir, pour 1 € risqué. */
export const exposure = (t: Trade) => t.legs.reduce((a, l) => a + (l.state === "ouvert" || l.state === "attend" ? (l.share * l.price) / l.risk : 0), 0);

/** Pourquoi le trade a perdu. `after` = les 24 bougies qui suivent la sortie. */
export function diagnose(t: Trade, after: Candle[], regimeAtExit: Regime): Mistake | null {
  if (t.r >= 0 || t.why === "fermé à la main") return null;
  const target = t.legs[0]!.target;
  if (t.why === "stop" && after.slice(0, 24).some((b) => t.dir * ((t.dir > 0 ? b.h : b.l) - target) >= 0)) return "stop trop serré";
  if (t.best >= 1) return "gain rendu";
  if (t.why === "temps") return "temps écoulé";
  if (t.best < 0.3) return "faux signal";
  return regimeAtExit !== t.regime ? "mauvais type de marché" : "perte normale";
}
