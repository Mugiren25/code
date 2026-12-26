/** Les 5 méthodes. Chacune regarde la dernière bougie terminée et répond par un signal, ou rien. */
import { VIOLENT_ATR, WARMUP, type Regime, type Series } from "./analysis.ts";
import type { Signal } from "./trade.ts";

export type MethodId = "tendance" | "cassure" | "retour" | "elan" | "retournement";
/** `strict` : signaux plus rares et plus nets. `skip` : types de marché où la méthode se tait. */
export interface Params { stopAtr: number; targetR: number; strict: boolean; skip: Regime[] }
export interface Method { id: MethodId; name: string; about: string; holdHours: number; find(s: Series, i: number, strict: boolean): { dir: 1 | -1; reason: string } | null }

export const METHODS: Method[] = [
  {
    id: "tendance", name: "Suivre la tendance", about: "Le marché monte ou baisse nettement : le bot entre après une petite pause.", holdHours: 96,
    find(s, i, strict) {
      const r = s.regime[i], b = s.c[i]!, e = s.ema20[i]!;
      if (s.adx[i]! < (strict ? 30 : 20)) return null;
      if (r === "hausse" && b.l <= e && b.c > e && b.c > b.o) return { dir: 1, reason: "Tendance à la hausse, rebond après une pause" };
      if (r === "baisse" && b.h >= e && b.c < e && b.c < b.o) return { dir: -1, reason: "Tendance à la baisse, rechute après une pause" };
      return null;
    },
  },
  {
    id: "cassure", name: "Cassure", about: "Le prix sort de sa zone des 48 dernières heures.", holdHours: 72,
    find(s, i, strict) {
      let hi = -Infinity, lo = Infinity;
      for (let k = i - 48; k < i; k++) { hi = Math.max(hi, s.c[k]!.h); lo = Math.min(lo, s.c[k]!.l); }
      const b = s.c[i]!, p = s.c[i - 1]!;
      if (b.h - b.l < (strict ? 1.6 : 1) * s.atr[i - 1]!) return null;
      if (b.c > hi && p.c <= hi) return { dir: 1, reason: "Plus haut des 48 dernières bougies dépassé" };
      if (b.c < lo && p.c >= lo) return { dir: -1, reason: "Plus bas des 48 dernières bougies cassé" };
      return null;
    },
  },
  {
    id: "retour", name: "Retour à la moyenne", about: "Le marché stagne et le prix s'écarte trop : le bot parie sur le retour.", holdHours: 36,
    find(s, i, strict) {
      if (s.regime[i] !== "stagne" || !s.sd[i]) return null;
      const z = (s.c[i]!.c - s.mean[i]!) / s.sd[i]!, w = strict ? 2.4 : 2, r = strict ? 25 : 32;
      if (z < -w && s.rsi[i]! < r) return { dir: 1, reason: "Marché calme, prix trop bas par rapport à sa moyenne" };
      if (z > w && s.rsi[i]! > 100 - r) return { dir: -1, reason: "Marché calme, prix trop haut par rapport à sa moyenne" };
      return null;
    },
  },
  {
    id: "elan", name: "Suivre l'élan", about: "Le prix accélère sur 24 heures : le bot suit le mouvement.", holdHours: 72,
    find(s, i, strict) {
      const w = strict ? 1.4 : 1, f = (k: number) => (s.c[k]!.c - s.c[k - 24]!.c) / (s.atr[k]! * Math.sqrt(24)), a = f(i), b = f(i - 1);
      if (a >= w && b < w && s.c[i]!.c > s.ema50[i]!) return { dir: 1, reason: "Forte accélération à la hausse sur 24 bougies" };
      if (a <= -w && b > -w && s.c[i]!.c < s.ema50[i]!) return { dir: -1, reason: "Forte accélération à la baisse sur 24 bougies" };
      return null;
    },
  },
  {
    id: "retournement", name: "Retournement", about: "Après un choc puis un retour rapide, le bot joue la reprise du choc, en 3 entrées avec un seul stop.", holdHours: 24,
    find(s, i, strict) {
      // Un choc fini il y a 1 à 8 bougies, effacé en grande partie depuis.
      for (let e = i - 1; e >= i - 8; e--) {
        const from = s.c[e - 6]!.c, move = s.c[e]!.c - from, a = s.atr[e - 6]!;
        if (Math.abs(move) < VIOLENT_ATR * a) continue;
        const back = (k: number) => (s.c[e]!.c - s.c[k]!.c) / move, need = strict ? 0.75 : 0.55;
        if (back(i) < need || back(i) > 1.1 || (i - 1 > e && back(i - 1) >= need)) continue;
        return move < 0 ? { dir: -1, reason: "Chute violente presque effacée : vente du rebond" } : { dir: 1, reason: "Hausse violente presque effacée : achat du creux" };
      }
      return null;
    },
  },
];
export const methodOf = (id: MethodId) => METHODS.find((m) => m.id === id)!;

export function signalAt(s: Series, i: number, m: Method, p: Params): Signal | null {
  if (i < WARMUP || !(s.atr[i]! > 0) || p.skip.includes(s.regime[i]!)) return null;
  const f = m.find(s, i, p.strict);
  if (!f) return null;
  const legs = m.id === "retournement"
    ? [{ offset: 0, target: p.targetR * 0.6 }, { offset: 0.25, target: p.targetR }, { offset: 0.5, target: p.targetR * 1.4 }]
    : [{ offset: 0, target: p.targetR }];
  return { method: m.id, dir: f.dir, regime: s.regime[i]!, reason: f.reason, stopDist: p.stopAtr * s.atr[i]!, holdHours: m.holdHours, legs };
}
