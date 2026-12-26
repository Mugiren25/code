import { existsSync, readFileSync } from "node:fs";
import { Store } from "./store.ts";

export interface Entry { type: string; at?: number; pnlSol?: number; costSol?: number; why?: string }

export function summarize(entries: Entry[]): string {
  const pnls = entries.flatMap((e) => (e.type === "close" && e.pnlSol !== undefined ? [e.pnlSol] : []));
  const rejects = entries.filter((e) => e.type === "reject").length;
  if (!pnls.length) return `Aucun trade terminé pour l'instant. Tokens refusés : ${rejects}.`;
  const total = pnls.reduce((a, b) => a + b, 0), best = Math.max(...pnls);
  let run = 0, peak = 0, drawdown = 0;
  for (const p of pnls) { run += p; peak = Math.max(peak, run); drawdown = Math.max(drawdown, peak - run); }
  const f = (n: number) => `${n >= 0 ? "+" : ""}${n.toFixed(4)} SOL`;
  return [
    `Trades terminés : ${pnls.length}   Tokens refusés : ${rejects}`,
    `Trades gagnants : ${((pnls.filter((p) => p > 0).length / pnls.length) * 100).toFixed(0)}%`,
    `Résultat total : ${f(total)} (frais inclus)`,
    `Résultat sans le meilleur trade : ${f(total - best)}`,
    `Pire trade : ${f(Math.min(...pnls))}   Plus grosse baisse : ${f(-drawdown)}`,
    ...(pnls.length < 100 ? [`Attention : ${pnls.length} trades, c'est trop peu pour conclure. Attends-en au moins 100.`] : []),
  ].join("\n");
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  if (process.argv.includes("--verifier")) process.exit(0); // voir index.ts
  const real = process.argv.includes("--real");
  const path = new Store(real ? "data-live" : "data").journalPath;
  console.log(real ? "ARGENT RÉEL" : "SIMULATION");
  console.log(summarize(existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []));
}
