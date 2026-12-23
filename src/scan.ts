/** Vérifie un token à partir de son adresse (CA). Ne déclenche jamais d'achat. */
import { z } from "zod";
import type { Config } from "./config.ts";
import { NoRouteError, type Jupiter } from "./market.ts";
import { getMintInfo, riskyExtensions } from "./safety.ts";
import type { Rpc } from "./solana.ts";

const num = z.number().nullable().optional(), str = z.string().nullable().optional(), bool = z.boolean().nullable().optional();
const move = z.object({ priceChange: num }).nullable().optional();
export const TokenInfo = z.object({
  id: z.string(), name: z.string(), symbol: z.string(), isVerified: bool, twitter: str, website: str, telegram: str,
  holderCount: num, mcap: num, liquidity: num, createdAt: str, firstPool: z.object({ createdAt: str }).nullable().optional(),
  stats5m: move, stats1h: move,
  audit: z.object({ topHoldersPercentage: num, devBalancePercentage: num, devMints: num, isSus: bool }).nullable().optional(),
});
export type TokenInfo = z.infer<typeof TokenInfo>;
export type Level = "good" | "warn" | "bad";
export interface Report {
  mint: string; name: string; symbol: string; mcap: number | null; verified: boolean; danger: number;
  title: string; advice: string; points: { level: Level; text: string }[];
}
/** null = la vérification n'a pas pu être faite. */
export interface Facts {
  /** Autres tokens trouvés avec le même symbole. */
  others: TokenInfo[] | null;
  mint: { mintAuthority: string | null; freezeAuthority: string | null; extensions: string[] } | null;
  lossPct: number | "no-route" | null;
  buyers: string[];
}

const CA = /(?<![0-9A-Za-z])[1-9A-HJ-NP-Za-km-z]{32,44}(?![0-9A-Za-z])/;
export const findCa = (text: string): string | null => CA.exec(text)?.[0] ?? null;
const fr = (n: number, digits = 0) => n.toLocaleString("fr-FR", { maximumFractionDigits: digits }).replace(/\s/g, " ");
const clean = (s: string, max = 40) => s.replace(/\s+/g, " ").trim().slice(0, max);

function age(minutes: number) {
  if (minutes < 60) return `${Math.max(0, Math.round(minutes))} min`;
  return minutes < 2880 ? `${Math.round(minutes / 60)} h` : `${Math.round(minutes / 1440)} jours`;
}

export function judge(t: TokenInfo, f: Facts, cfg: Config["safety"], now: number): Report {
  const points: Report["points"] = [], add = (level: Level, text: string) => points.push({ level, text });
  const verified = t.isVerified === true, a = t.audit, symbol = clean(t.symbol, 15);
  add(verified ? "good" : "warn", verified ? "Vérifié par Jupiter" : "Pas vérifié par Jupiter");

  const same = (f.others ?? []).filter((o) => o.id !== t.id && o.symbol.trim().toUpperCase() === t.symbol.trim().toUpperCase());
  const official = same.find((o) => o.isVerified), biggest = same.reduce<TokenInfo | null>((m, o) => ((o.mcap ?? 0) > (m?.mcap ?? 0) ? o : m), null);
  if (!f.others) add("warn", "Copies non recherchées : Jupiter n'a pas répondu");
  else if (!verified && official) add("bad", `Copie possible : un autre ${symbol} est vérifié (${clean(official.name)}, ${official.id})`);
  else if (!verified && biggest && (biggest.mcap ?? 0) > (t.mcap ?? 0)) add("bad", `Un autre ${symbol} est plus gros, vérifie que tu as la bonne adresse (${clean(biggest.name)}, ${biggest.id})`);
  else if (same.length) add(verified ? "good" : "warn", `${same.length} autre(s) token(s) avec le même symbole : compare bien l'adresse`);
  else add("good", "Aucun autre token trouvé avec ce symbole");

  if (!f.mint) add("warn", "Droits du créateur non vérifiés : Solana n'a pas répondu");
  else {
    add(f.mint.mintAuthority ? "bad" : "good", f.mint.mintAuthority ? "Le créateur peut encore créer des tokens" : "Le créateur ne peut plus créer de tokens");
    add(f.mint.freezeAuthority ? "bad" : "good", f.mint.freezeAuthority ? "Le créateur peut geler tes tokens" : "Le créateur ne peut pas geler tes tokens");
    const risky = riskyExtensions(f.mint.extensions);
    if (risky.length) add("bad", `Fonctions à risque dans le token : ${risky.join(", ")}`);
  }

  if (f.lossPct === "no-route") add("bad", "Aucune route pour le revendre en ce moment");
  else if (f.lossPct === null) add("warn", "Revente non testée");
  else add(f.lossPct > cfg.maxRoundTripLossPct ? "bad" : "good", `Acheter puis revendre 0,1 SOL tout de suite coûte ${fr(Math.max(0, f.lossPct), 1)} %`);

  if (t.liquidity == null) add("warn", "Liquidité inconnue");
  else if (t.liquidity < cfg.minLiquidityUsd) add("bad", `Liquidité trop faible : ${fr(t.liquidity)} $ (minimum du bot : ${fr(cfg.minLiquidityUsd)} $)`);
  else add("good", `Liquidité : ${fr(t.liquidity)} $`);

  if (a?.topHoldersPercentage == null) add("warn", "Part des plus gros détenteurs inconnue");
  // Sur un token vérifié, ce sont souvent des plateformes d'échange.
  else add(a.topHoldersPercentage <= cfg.maxTop10Pct ? "good" : verified ? "warn" : "bad", `Les plus gros détenteurs ont ${fr(a.topHoldersPercentage, 1)} % des tokens`);
  const dev = a?.devBalancePercentage ?? 0;
  if (dev >= 0.1) add(dev > 5 ? "bad" : "warn", `Le créateur garde ${fr(dev, 1)} % des tokens`);
  if ((a?.devMints ?? 0) >= 10) add("warn", `Le créateur a déjà lancé ${fr(a!.devMints!)} tokens`);
  if (a?.isSus) add("bad", "Signalé comme suspect par Jupiter");
  if (t.holderCount != null) add(t.holderCount < 200 ? "warn" : "good", `${fr(t.holderCount)} détenteurs`);

  const minutes = (now - Date.parse(t.firstPool?.createdAt ?? t.createdAt ?? "")) / 60_000;
  if (Number.isFinite(minutes)) add(minutes < 1440 ? "warn" : "good", `Créé il y a ${age(minutes)}`);
  else add("warn", "Âge inconnu");
  const m5 = t.stats5m?.priceChange ?? 0, h1 = t.stats1h?.priceChange ?? 0;
  if (m5 <= -30 || h1 <= -50) add("bad", `Le prix s'écroule : ${fr(Math.min(m5, h1))} % en ${m5 <= h1 ? "5 min" : "1 h"}`);
  else if (m5 >= 50 || h1 >= 100) add("warn", `Déjà monté très vite : +${fr(Math.max(m5, h1))} % en ${m5 >= h1 ? "5 min" : "1 h"}`);

  if (!t.twitter && !t.website && !t.telegram) add("warn", "Aucun site ni réseau social indiqué sur Jupiter");
  else if (!verified) add("warn", /(?:x|twitter)\.com\/[^/]+\/status\//i.test(t.twitter ?? "")
    ? "Son lien X mène à un simple tweet, pas au compte d'un projet" : "Il a des liens, mais n'importe qui peut en mettre : ce n'est pas une preuve");
  if (f.buyers.length) add("good", `Acheté récemment par ${f.buyers.join(", ")}`);

  const danger = points.filter((p) => p.level === "bad").length, rank = { bad: 0, warn: 1, good: 2 };
  points.sort((x, y) => rank[x.level] - rank[y.level]);
  const unknown = !f.others || !f.mint || f.lossPct === null;
  return {
    mint: t.id, name: clean(t.name), symbol, mcap: t.mcap ?? null, verified, danger, points,
    title: `${verified ? "VÉRIFIÉ" : "PAS VÉRIFIÉ"}${danger ? (verified ? ", mais attention" : ", risqué") : ""}`,
    advice: verified ? "Jupiter reconnaît ce token. Ça ne dit pas que son prix va monter."
      : danger ? `${danger} gros point(s) rouge(s). Mieux vaut ne pas acheter.`
      : unknown ? "Pas de point rouge, mais une partie des vérifications a échoué. Réessaie avant de décider."
      : "Pas de point rouge, mais rien ne prouve qu'il est officiel.",
  };
}

export function asText(r: Report): string {
  const icon = { bad: "🔴", warn: "🟠", good: "🟢" };
  return [
    `${r.danger ? "⛔" : r.verified ? "✅" : "⚠️"} ${r.title}`,
    `${r.name} (${r.symbol})${r.mcap === null ? "" : `, capitalisation ${fr(r.mcap)} $`}`,
    r.advice, "", ...r.points.map((p) => `${icon[p.level]} ${p.text}`), "", r.mint,
  ].join("\n");
}

export interface ScanDeps {
  jupiter: Pick<Jupiter, "tokens" | "buy" | "sell">;
  rpc: Pick<Rpc, "call">;
  safety: Config["safety"];
  buyers: (mint: string) => string[];
  /** Vrai si le bot a une position ouverte : ses propres ventes passent d'abord. */
  trading: () => boolean;
}

/** Rend une fonction qui vérifie une CA. Ses erreurs sont des phrases à montrer telles quelles. */
export function createScanner(d: ScanDeps) {
  let busy = false;
  const search = async (q: string) => z.array(TokenInfo).parse(await d.jupiter.tokens(q));
  const roundTrip = async (ca: string): Promise<Facts["lossPct"]> => {
    if (d.trading()) return null;
    try { return (1 - await d.jupiter.sell(ca, await d.jupiter.buy(ca, 0.1)) / 0.1) * 100; }
    catch (e) { return e instanceof NoRouteError ? "no-route" : null; }
  };
  return async (text: string): Promise<Report> => {
    const ca = findCa(text);
    if (!ca) throw new Error("Je ne vois pas d'adresse de token Solana. Copie la CA en entier.");
    if (busy) throw new Error("Je vérifie déjà un token. Réessaie dans quelques secondes.");
    busy = true;
    try {
      const found = await search(ca).catch(() => { throw new Error("Jupiter ne répond pas. Réessaie dans une minute."); });
      const token = found.find((t) => t.id === ca);
      if (!token) throw new Error("Aucun token trouvé à cette adresse. Vérifie que c'est la CA, pas l'adresse d'un wallet ou d'une paire. S'il vient d'être créé, réessaie dans une minute.");
      const [others, mint, lossPct] = await Promise.all([
        search(token.symbol).catch(() => null), getMintInfo(d.rpc, ca).catch(() => null), roundTrip(ca),
      ]);
      return judge(token, { others, mint, lossPct, buyers: d.buyers(ca) }, d.safety, Date.now());
    } finally { busy = false; }
  };
}
