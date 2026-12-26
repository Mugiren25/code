/** Règles de risque, les mêmes en démo et dans le backtest. Elles ne connaissent ni les méthodes ni le gain espéré. */
import { HOUR, marketOf, type Market } from "./data.ts";
import { exposure, type Trade } from "./trade.ts";

/** Tout est en % du compte. `stopPct` se compte depuis le plus haut du compte, `minRiskPct` est la plus petite mise normale. */
export const LIMITS = { riskPct: 1, minRiskPct: 0.25, openRiskPct: 3, dayLossPct: 3, weekLossPct: 6, stopPct: 10, marginPct: 50, minTargetVsCost: 4 };
/** `riskEur` = perte prévue au stop. 0 = trade à blanc, sans effet sur le solde. */
export interface Sized extends Trade { riskEur: number }
export interface Period { date: string; start: number; halted: boolean }
export interface Account { balance: number; day: Period; week: Period; peak: number; stopped: boolean }

const DAY = 24 * HOUR, iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
/** Lundi de la semaine, en heure UTC. */
export const weekOf = (ms: number) => iso(ms - ((new Date(ms).getUTCDay() + 6) % 7) * DAY);
export const newAccount = (balance: number, now: number): Account => ({ balance, day: { date: iso(now), start: balance, halted: false }, week: { date: weekOf(now), start: balance, halted: false }, peak: balance, stopped: false });

/** Ouvre une nouvelle journée ou une nouvelle semaine quand la date change. */
export function roll(a: Account, equity: number, now: number) {
  if (a.day.date !== iso(now)) a.day = { date: iso(now), start: equity, halted: false };
  if (a.week.date !== weekOf(now)) a.week = { date: weekOf(now), start: equity, halted: false };
}

export type Trip = "jour" | "semaine" | "arrêt complet";
/** Limites qui viennent d'être atteintes. Chacune n'est signalée qu'une fois. */
export function trips(a: Account, equity: number): Trip[] {
  const out: Trip[] = [], under = (value: number, start: number, pct: number) => value <= start * (1 - pct / 100);
  a.peak = Math.max(a.peak, equity);
  if (!a.day.halted && under(equity, a.day.start, LIMITS.dayLossPct)) { a.day.halted = true; out.push("jour"); }
  if (!a.week.halted && under(equity, a.week.start, LIMITS.weekLossPct)) { a.week.halted = true; out.push("semaine"); }
  // Sans la place d'une petite mise avant le seuil, tout serait refusé pour toujours : l'arrêt se déclenche donc juste avant.
  if (!a.stopped && under(equity * (1 - LIMITS.minRiskPct / 100), a.peak, LIMITS.stopPct)) { a.stopped = true; out.push("arrêt complet"); }
  return out;
}

/** Somme à risquer sur ce trade, ou la raison du refus. `open` = trades avec argent déjà ouverts, `of` = marché d'un trade, avec le levier de ce compte. */
export function allow(a: Account, equity: number, open: Sized[], t: Trade, m: Market, weight: number, of: (id: string) => Market = marketOf): { risk: number } | { why: string } {
  if (![a.balance, equity, a.peak, a.day.start, a.week.start, weight, t.entry, t.stop, ...t.legs.flatMap((l) => [l.price, l.target, l.risk])].every((x) => Number.isFinite(x) && x > 0) || weight > 1) return { why: "ordre invalide" };
  if (t.dir * (t.entry - t.stop) <= 0 || t.legs.some((l) => t.dir * (l.target - t.entry) <= 0)) return { why: "stop ou objectif du mauvais côté" };
  if (a.stopped) return { why: "arrêt complet : le compte a trop baissé" };
  if (a.week.halted) return { why: "perte maximum de la semaine atteinte" };
  if (a.day.halted) return { why: "perte maximum du jour atteinte" };
  if (open.some((x) => x.market === m.id)) return { why: "un trade est déjà ouvert sur ce marché" };
  const wanted = (equity * LIMITS.riskPct * weight) / 100, risked = open.reduce((s, x) => s + x.riskEur, 0);
  // Près d'une limite, la mise se réduit pour tenir dans la place restante. Sous un quart de la mise voulue, le trade est refusé.
  const free = (equity * LIMITS.openRiskPct) / 100 - risked;
  if (free < wanted / 4) return { why: `déjà près de ${LIMITS.openRiskPct} % du compte en jeu` };
  // Même si tous les stops sont touchés, le compte doit rester au-dessus des trois limites de perte.
  const floor = Math.max(a.day.start * (1 - LIMITS.dayLossPct / 100), a.week.start * (1 - LIMITS.weekLossPct / 100), a.peak * (1 - LIMITS.stopPct / 100));
  const room = Math.min(a.balance, equity) - risked - floor;
  if (room < wanted / 4) return { why: "une perte ferait dépasser une limite de perte" };
  const first = t.legs[0]!;
  if (Math.abs(first.target - t.entry) < LIMITS.minTargetVsCost * (first.risk - Math.abs(t.entry - t.stop))) return { why: "les frais mangent trop du gain visé" };
  const used = open.reduce((s, x) => s + (x.riskEur * exposure(x)) / of(x.market).leverage, 0);
  const risk = Math.min(wanted, free, room, ((equity * LIMITS.marginPct) / 100 - used) / (exposure(t) / m.leverage));
  return risk < wanted / 4 ? { why: "pas assez de marge disponible" } : { risk };
}
