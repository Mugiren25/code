/** Avis de RugCheck.xyz sur un token Solana. Il repère des pièges connus, mais ne prédit pas une chute de prix. */
import { z } from "zod";
import type { Config } from "./config.ts";
import { fetchJson, RateLimiter } from "./http.ts";

const num = z.number().nullable().optional();
const RawReport = z.object({
  mint: z.string(), score_normalised: z.number(), rugged: z.boolean().nullable().optional(),
  risks: z.array(z.object({ name: z.string(), level: z.string() })).nullable().optional(),
  token: z.object({ supply: num }).nullable().optional(),
  insiderNetworks: z.array(z.object({ currentHolding: num, activeAccounts: num })).nullable().optional(),
  markets: z.array(z.object({ lp: z.object({ quoteUSD: num, lpLockedPct: num }).nullable().optional() })).nullable().optional(),
});
export interface Rug {
  /** Note de risque de 0 (aucun signal) à 100. */
  score: number;
  rugged: boolean;
  /** Pièges graves, en français. */
  dangers: string[];
  /** Part de l'offre tenue par des wallets liés entre eux. null = le calcul du site n'est pas fiable pour ce token. */
  insidersPct: number | null;
  /** Part bloquée de la liquidité, dans la plus grosse pool. */
  lockedPct: number | null;
}

const FR: Record<string, string> = {
  "Creator history of rugged tokens": "le créateur a déjà fait des rugs",
  "Large Amount of LP Unlocked": "le créateur peut retirer la liquidité",
  "Low Liquidity": "liquidité trop faible",
  "Mint Authority still enabled": "le créateur peut encore créer des tokens",
  "Freeze Authority still enabled": "le créateur peut geler les tokens",
  "Single holder ownership": "un seul wallet a une énorme part",
  "Top 10 holders high ownership": "les 10 premiers ont une énorme part",
  "High ownership": "les plus gros wallets ont presque tout",
};

export function parseRug(raw: unknown, mint: string): Rug {
  const r = RawReport.parse(raw);
  if (r.mint !== mint) throw new Error("RugCheck : réponse pour un autre token");
  const supply = r.token?.supply ?? 0, held = (r.insiderNetworks ?? []).reduce((s, n) => s + (n.currentHolding ?? 0), 0);
  const pct = supply > 0 ? (held / supply) * 100 : NaN;
  const main = (r.markets ?? []).flatMap((m) => (m.lp ? [m.lp] : [])).sort((a, b) => (b.quoteUSD ?? 0) - (a.quoteUSD ?? 0))[0];
  return {
    score: Math.round(r.score_normalised), rugged: r.rugged === true,
    dangers: [...new Set((r.risks ?? []).filter((x) => x.level === "danger").map((x) => FR[x.name] ?? x.name.replace(/\s+/g, " ").slice(0, 60)))],
    insidersPct: pct <= 100 ? pct : null, // un même wallet compté dans plusieurs groupes peut dépasser 100 %
    lockedPct: main?.lpLockedPct ?? null,
  };
}

/** Raisons de refuser l'achat. Liste vide = rien trouvé. */
export function rugProblems(r: Rug, cfg: Config["rugcheck"]): string[] {
  const why = [...(r.rugged ? ["déjà marqué comme rug"] : []), ...r.dangers];
  if (r.score >= cfg.maxScore || why.length) return [`RugCheck ${r.score}/100 de risque${why.length ? ` : ${why.join(", ")}` : ""}`];
  return [];
}
const pc = (n: number) => `${Math.round(n)} %`;
export const rugText = (r: Rug) => `RugCheck ${r.score}/100 de risque${r.insidersPct === null ? "" : `, wallets liés ${pc(r.insidersPct)}`}${r.lockedPct === null ? "" : `, liquidité bloquée ${pc(r.lockedPct)}`}.`;

const limiter = new RateLimiter(300);
export const getRug = async (mint: string): Promise<Rug> => parseRug(await fetchJson("RugCheck", `https://api.rugcheck.xyz/v1/tokens/${encodeURIComponent(mint)}/report`, {}, { limiter }), mint);
