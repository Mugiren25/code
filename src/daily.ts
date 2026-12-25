/** Bilan envoyé une fois par jour, à heure fixe de l'ordinateur. */
import { existsSync, readFileSync } from "node:fs";
import type { Config } from "./config.ts";
import type { Engine } from "./engine.ts";
import type { Count, Refused } from "./refused.ts";
import { average, walletResults, type Score } from "./scores.ts";
import { writeSafe } from "./store.ts";
import type { Board, JournalEntry } from "./web.ts";

const LATE_MS = 30 * 60_000;
export interface Period { from: number; to: number; late: boolean }

/** Dernier passage de l'heure choisie, à l'heure de l'ordinateur. */
export function lastSlot(now: number, hour: number): number {
  const d = new Date(now), at = (day: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + day, hour).getTime();
  return at(0) <= now ? at(0) : at(-1);
}

export class Daily {
  private path: string;
  private hour: number;
  private last: number | null = null;
  constructor(path: string, hour: number, now = Date.now()) {
    this.path = path; this.hour = hour;
    try { const n = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")).last : null; if (Number.isFinite(n)) this.last = n; } catch { /* fichier abîmé : on repart du dernier soir */ }
    if (this.last === null || this.last > now) this.done(lastSlot(now, hour)); // premier démarrage : le premier bilan part au prochain soir
  }
  /** Période à résumer, ou null si le bilan est déjà parti. Ordinateur éteint le soir : il part au démarrage suivant. */
  due(now: number): Period | null {
    const to = lastSlot(now, this.hour);
    return to > this.last! ? { from: this.last!, to, late: now - to > LATE_MS } : null;
  }
  done(to: number) { this.last = to; writeSafe(this.path, JSON.stringify({ last: to })); }
}

export interface DayData {
  entries: JournalEntry[]; wallets: { address: string; label: string }[]; scores: Map<string, Score>; refused: Count;
  equity: number; open: number; openPnl: number; unit: string;
}
export function dayData(engine: Engine, cfg: Config, board: Board, refused: Refused, unit: string, p: Period): DayData {
  const open = Object.values(engine.state.positions);
  return {
    entries: board.history(), wallets: cfg.wallets, scores: board.scores(cfg.wallets), refused: refused.between(p.from, p.to), unit,
    equity: engine.equity(), open: open.length, openPnl: open.reduce((s, x) => s + x.realizedSol + x.valueSol - x.costSol, 0),
  };
}
const pct = (n: number) => `${n >= 0 ? "+" : "−"}${Math.abs(n).toFixed(0)} %`;

export function dayText(d: DayData, p: Period): string {
  const money = (n: number) => `${n >= 0 ? "+" : "−"}${Math.abs(n).toFixed(4)} ${d.unit}`;
  const inside = d.entries.filter((e) => (e.at ?? 0) > p.from && (e.at ?? 0) <= p.to);
  const closes = inside.filter((e) => e.type === "close" && e.pnlSol !== undefined), buys = inside.filter((e) => e.type === "buy").length, rejects = inside.filter((e) => e.type === "reject").length;
  const lines: string[] = [];
  if (closes.length) {
    const sorted = [...closes].sort((a, b) => b.pnlSol! - a.pnlSol!), best = sorted[0]!, worst = sorted.at(-1)!, won = closes.filter((e) => e.pnlSol! > 0).length;
    const total = closes.reduce((s, e) => s + e.pnlSol!, 0);
    lines.push(`${total >= 0 ? "🟢" : "🔴"} Résultat : ${money(total)}`, `${closes.length} trade${closes.length > 1 ? "s" : ""} : ${won} gagné${won > 1 ? "s" : ""}, ${closes.length - won} perdu${closes.length - won > 1 ? "s" : ""}`);
    if (best.pnlSol! > 0) lines.push(`🏆 Meilleur trade : ${best.name} ${money(best.pnlSol!)}`);
    if (worst.pnlSol! <= 0) lines.push(`💥 Pire trade : ${worst.name} ${money(worst.pnlSol!)}${worst.why ? `, ${worst.why}` : ""}`);
    // Les anciens achats sont cherchés dans tout le journal, mais seuls les trades de la période comptent.
    const label = new Map(d.wallets.map((w) => [w.address, w.label]));
    const top = [...walletResults(d.entries.filter((e) => e.type !== "close" || closes.includes(e)), d.wallets)].filter(([a]) => label.has(a)).map(([a, l]) => ({ name: label.get(a)!, avg: average(l), n: l.length })).sort((a, b) => b.avg - a.avg)[0];
    if (top && top.avg > 0) lines.push(`👛 Meilleur wallet : ${top.name}, ${pct(top.avg)} en moyenne sur ${top.n} trade${top.n > 1 ? "s" : ""}`);
  } else lines.push("Aucun trade terminé.");
  if (buys) lines.push(`Achats faits : ${buys}`);
  lines.push(`Solde : ${d.equity.toFixed(4)} ${d.unit}${d.open ? `, dont ${d.open} trade${d.open > 1 ? "s" : ""} encore ouvert${d.open > 1 ? "s" : ""} (${money(d.openPnl)})` : ""}`);
  if (rejects) lines.push(`🛡 Refus : ${rejects}`);
  const r = d.refused;
  if (r.checked) lines.push(`Refus vérifiés 24 h après : ${r.checked}, dont ${r.down} en forte baisse (perte évitée) et ${r.up} en forte hausse (gain raté)`);
  const drop = d.wallets.filter((w) => d.scores.get(w.address)?.level === "drop");
  if (drop.length) lines.push(`⚠️ À enlever : ${drop.map((w) => `${w.label} (${pct(d.scores.get(w.address)!.avgPct)} par trade)`).join(", ")}`);
  return lines.join("\n");
}

const date = (ms: number) => new Date(ms).toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });
export function dayMessage(sections: { name: string; text: string }[], p: Period, real: boolean): string {
  const from = new Date(p.from), title = `📅 Bilan du ${date(p.to)}${p.late ? " (en retard)" : ""}`;
  return [title, real ? "ARGENT RÉEL" : "Simulation, argent fictif", `Depuis ${date(p.from)} à ${from.getHours()} h`, ...sections.map((s) => `\n${sections.length > 1 ? `${s.name}\n` : ""}${s.text}`)].join("\n");
}
