/** Note de chaque wallet : ce que le bot a gagné ou perdu en moyenne quand il l'a suivi. */
import type { JournalEntry } from "./web.ts";

/** Avant ce nombre de trades, un wallet n'est pas jugé : trop de hasard. */
export const MIN_TRADES = 10;
const MIN_TO_DROP = 20, LAST = 50;
/** Moyenne par trade, en %. Quelques pertes sont normales, donc un wallet proche de zéro n'est pas puni. */
const BAD_PCT = -5, DROP_PCT = -15;

export interface Score { trades: number; wins: number; avgPct: number; level: "new" | "good" | "bad" | "drop" }
interface Wallet { address: string; label: string }

/** Résultat en % de la mise : comparable entre une petite et une grosse mise, et entre simulation et réel. */
export function walletResults(entries: JournalEntry[], wallets: Wallet[]): Map<string, number[]> {
  const byLabel = new Map<string, string | null>();
  for (const w of wallets) byLabel.set(w.label, byLabel.has(w.label) ? null : w.address); // deux wallets du même nom : impossible à départager
  const bought = new Map<string, string[]>(), out = new Map<string, number[]>();
  for (const e of entries) {
    if (!e.mint) continue;
    // Les anciens achats ne gardaient que les noms des wallets, dans la phrase d'explication.
    if (e.type === "buy") bought.set(e.mint, e.buyers ?? (e.reason?.split(" ont acheté.")[0] ?? "").split(", ").flatMap((l) => byLabel.get(l) ?? []));
    if (e.type !== "close" || e.pnlSol === undefined || !e.costSol) continue;
    for (const w of new Set(e.buyers ?? bought.get(e.mint) ?? [])) out.set(w, [...(out.get(w) ?? []), (e.pnlSol / e.costSol) * 100]);
  }
  return out;
}

export const average = (l: number[]) => l.reduce((a, b) => a + b, 0) / l.length;

export function walletScores(entries: JournalEntry[], wallets: Wallet[]): Map<string, Score> {
  const out = new Map<string, Score>();
  for (const [address, all] of walletResults(entries, wallets)) {
    const l = all.slice(-LAST), avgPct = average(l), n = l.length;
    out.set(address, {
      trades: n, wins: l.filter((p) => p > 0).length, avgPct,
      level: n < MIN_TRADES ? "new" : n >= MIN_TO_DROP && avgPct <= DROP_PCT ? "drop" : avgPct <= BAD_PCT ? "bad" : "good",
    });
  }
  return out;
}

export const isWeak = (s: Score | undefined) => s?.level === "bad" || s?.level === "drop";
