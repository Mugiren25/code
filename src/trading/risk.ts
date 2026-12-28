/** Règles de risque, les mêmes en démo et dans le test sur le passé. Elles ne connaissent ni les méthodes ni le gain espéré. */
import { DAY, marketOf, type Market } from "./data.ts";
import { exposure, type Trade } from "./trade.ts";

/** Tout est en % du compte. `stopPct` se compte depuis le plus haut du compte. `minTargetVsCost` ne sert qu'aux trades qui ont un objectif. */
export interface Limits { riskPct: number; openRiskPct: number; dayLossPct: number; weekLossPct: number; stopPct: number; marginPct: number; minTargetVsCost: number }
export const LIMITS: Limits = { riskPct: 1, openRiskPct: 3, dayLossPct: 3, weekLossPct: 6, stopPct: 10, marginPct: 50, minTargetVsCost: 4 };
/** Compte rapide : petite mise, car ses bots perdent 3 trades sur 4 et en ont jusqu'à 14 ouverts ensemble. Choisie avec la pire baisse de 2021–2024, voir docs/superpowers/specs/2026-12-28-bot-elan-design.md. */
export const ELAN_LIMITS: Limits = { ...LIMITS, riskPct: 0.1 };
/** Près d'une limite, la mise peut se réduire jusqu'à ce quart. En dessous, le trade est refusé. */
const LEAST = 1 / 4;

/** `riskEur` = perte prévue au stop. */
export interface Sized extends Trade { riskEur: number }
export interface Period { date: string; start: number; halted: boolean }
export interface Account { balance: number; day: Period; week: Period; peak: number; stopped: boolean }

const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
/** Lundi de la semaine, en heure UTC. */
export const weekOf = (ms: number) => iso(ms - ((new Date(ms).getUTCDay() + 6) % 7) * DAY);
export const newAccount = (balance: number, now: number): Account => ({ balance, day: { date: iso(now), start: balance, halted: false }, week: { date: weekOf(now), start: balance, halted: false }, peak: balance, stopped: false });
/** Valeur prudente du compte : l'argent encaissé, moins les pertes en cours. Un gain pas encore encaissé ne compte pas, donc le rendre ne déclenche aucune limite. */
export const careful = (balance: number, open: number[]) => open.reduce((a, x) => a + Math.min(0, x), balance);

/** Ouvre une nouvelle journée ou une nouvelle semaine quand la date change. */
export function roll(a: Account, value: number, now: number) {
  if (a.day.date !== iso(now)) a.day = { date: iso(now), start: value, halted: false };
  if (a.week.date !== weekOf(now)) a.week = { date: weekOf(now), start: value, halted: false };
}

export type Trip = "jour" | "semaine" | "arrêt complet";
/** Limites qui viennent d'être atteintes. Chacune n'est signalée qu'une fois. */
export function trips(a: Account, value: number, l: Limits = LIMITS): Trip[] {
  const out: Trip[] = [], under = (x: number, start: number, pct: number) => x <= start * (1 - pct / 100);
  a.peak = Math.max(a.peak, value);
  if (!a.day.halted && under(value, a.day.start, l.dayLossPct)) { a.day.halted = true; out.push("jour"); }
  if (!a.week.halted && under(value, a.week.start, l.weekLossPct)) { a.week.halted = true; out.push("semaine"); }
  // Sans la place d'une petite mise avant le seuil, tout serait refusé pour toujours : l'arrêt se déclenche donc juste avant.
  if (!a.stopped && under(value * (1 - (l.riskPct * LEAST) / 100), a.peak, l.stopPct)) { a.stopped = true; out.push("arrêt complet"); }
  return out;
}

/** Somme à risquer sur ce trade, ou la raison du refus. `open` = trades déjà ouverts, `of` = marché d'un trade, avec le levier de ce compte. */
export function allow(a: Account, value: number, open: Sized[], t: Trade, m: Market, l: Limits = LIMITS, of: (id: string) => Market = marketOf): { risk: number } | { why: string } {
  const first = t.legs[0], targets = t.legs.flatMap((x) => (x.target === undefined ? [] : [x.target]));
  if (!first || ![a.balance, value, a.peak, a.day.start, a.week.start, t.entry, t.stop, ...targets, ...t.legs.flatMap((x) => [x.price, x.risk])].every((x) => Number.isFinite(x) && x > 0)) return { why: "ordre invalide" };
  if (t.dir * (t.entry - t.stop) <= 0 || targets.some((x) => t.dir * (x - t.entry) <= 0)) return { why: "stop ou objectif du mauvais côté" };
  if (a.stopped) return { why: "arrêt complet : le compte a trop baissé" };
  if (a.week.halted) return { why: "perte maximum de la semaine atteinte" };
  if (a.day.halted) return { why: "perte maximum du jour atteinte" };
  if (open.some((x) => x.market === m.id && x.method === t.method)) return { why: "un trade est déjà ouvert sur ce marché" };
  const wanted = (value * l.riskPct) / 100, risked = open.reduce((s, x) => s + x.riskEur, 0);
  // Près d'une limite, la mise se réduit pour tenir dans la place restante.
  const free = (value * l.openRiskPct) / 100 - risked;
  if (free < wanted * LEAST) return { why: `déjà près de ${l.openRiskPct} % du compte en jeu` };
  // Même si tous les stops sont touchés, le compte doit rester au-dessus des trois limites de perte.
  const floor = Math.max(a.day.start * (1 - l.dayLossPct / 100), a.week.start * (1 - l.weekLossPct / 100), a.peak * (1 - l.stopPct / 100));
  const room = Math.min(a.balance, value) - risked - floor;
  if (room < wanted * LEAST) return { why: "une perte ferait dépasser une limite de perte" };
  if (first.target !== undefined && Math.abs(first.target - t.entry) < l.minTargetVsCost * (first.risk - Math.abs(t.entry - t.stop))) return { why: "les frais mangent trop du gain visé" };
  const used = open.reduce((s, x) => s + (x.riskEur * exposure(x)) / of(x.market).leverage, 0);
  const risk = Math.min(wanted, free, room, ((value * l.marginPct) / 100 - used) / (exposure(t) / m.leverage));
  return risk < wanted * LEAST ? { why: "pas assez de marge disponible" } : { risk };
}
