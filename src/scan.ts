/** Vérifie un token à partir de son adresse (CA). Ne déclenche jamais d'achat. */
import { z } from "zod";
import type { Config } from "./config.ts";
import { NoRouteError, type Jupiter } from "./market.ts";
import { PLATFORM_TOKENS, type Found } from "./questions.ts";
import type { Rug } from "./rugcheck.ts";
import { getMintInfo, riskyExtensions } from "./safety.ts";
import type { Rpc } from "./solana.ts";

const num = z.number().nullable().optional(), str = z.string().nullable().optional(), bool = z.boolean().nullable().optional();
const move = z.object({ priceChange: num, holderChange: num, buyVolume: num, sellVolume: num, numBuys: num, numSells: num, numTraders: num }).nullable().optional();
export const TokenInfo = z.object({
  id: z.string(), name: z.string(), symbol: z.string(), isVerified: bool, twitter: str, website: str, telegram: str, dev: str,
  holderCount: num, mcap: num, liquidity: num, createdAt: str, firstPool: z.object({ createdAt: str }).nullable().optional(),
  stats5m: move, stats1h: move, stats6h: move, stats24h: move, usdPrice: num, fdv: num, launchpad: str, organicScoreLabel: str,
  audit: z.object({ topHoldersPercentage: num, devBalancePercentage: num, devMints: num, isSus: bool }).nullable().optional(),
});
export type TokenInfo = z.infer<typeof TokenInfo>;
/** Recherche Jupiter par symbole, avec le token lui-même en plus s'il manque. */
export async function searchJupiter(jupiter: Pick<Jupiter, "tokens">, symbol: string, mint: string): Promise<Found[]> {
  const search = async (q: string) => z.array(TokenInfo).parse(await jupiter.tokens(q)), list = await search(symbol);
  if (!list.some((t) => t.id === mint)) list.push(...await search(mint).catch(() => []));
  return list.map((t) => ({
    id: t.id, name: t.name, symbol: t.symbol, mcap: t.mcap ?? 0, liquidity: t.liquidity ?? 0, verified: t.isVerified === true,
    createdAt: Date.parse(t.firstPool?.createdAt ?? t.createdAt ?? "") || null, devMints: t.audit?.devMints ?? null,
  }));
}
export type Level = "good" | "warn" | "bad";
export interface Report {
  mint: string; name: string; symbol: string; mcap: number | null; creator: string | null; verified: boolean; danger: number;
  title: string; advice: string;
  risk: { level: 1 | 2 | 3; title: string; lines: string[] };
  record: string[];
  details: { label: string; value: string }[];
  points: { level: Level; text: string }[];
}
/** null = la vérification n'a pas pu être faite. */
export interface Facts {
  /** Autres tokens trouvés avec le même symbole. */
  others: TokenInfo[] | null;
  mint: { mintAuthority: string | null; freezeAuthority: string | null; extensions: string[] } | null;
  lossPct: number | "no-route" | null;
  buyers: string[];
  rug?: (Rug & { refused: boolean }) | null;
  /** Gain ou perte de chaque trade terminé du bot, en SOL. */
  results: number[];
}

const CA = /(?<![0-9A-Za-z])[1-9A-HJ-NP-Za-km-z]{32,44}(?![0-9A-Za-z])/;
export const findCa = (text: string): string | null => CA.exec(text)?.[0] ?? null;
export const fr = (n: number, digits = 0) => n.toLocaleString("fr-FR", { maximumFractionDigits: digits }).replace(/\s/g, " ");
export const clean = (s: string, max = 40) => s.replace(/\s+/g, " ").trim().slice(0, max);

export function age(minutes: number) {
  if (minutes < 60) return `${Math.max(0, Math.round(minutes))} min`;
  return minutes < 2880 ? `${Math.round(minutes / 60)} h` : `${Math.round(minutes / 1440)} jours`;
}

/** En dessous, un winrate est surtout du hasard. */
const MIN_RESULTS = 30;
/** Bilan du bot sur tous ses trades. Ce n'est pas une prévision pour un token. */
export function record(pnls: number[], unit = "SOL"): string[] {
  const n = pnls.length;
  if (n < MIN_RESULTS) return [`Pas encore de winrate : le bot a terminé ${n} trade(s), il en faut au moins ${MIN_RESULTS}.`];
  const wins = pnls.filter((p) => p > 0), losses = pnls.filter((p) => p <= 0);
  const mean = (l: number[]) => (l.length ? Math.abs(l.reduce((a, b) => a + b, 0) / l.length) : 0), win = mean(wins), loss = mean(losses);
  return [
    `Winrate du bot : ${fr((wins.length / n) * 100)} % sur ${n} trades terminés.`,
    ...(win && loss ? [`Gain moyen ${fr(win, unit === "SOL" ? 4 : 6)} ${unit}, perte moyenne ${fr(loss, unit === "SOL" ? 4 : 6)} ${unit} : il faut gagner plus de ${fr((loss / (win + loss)) * 100)} % des trades pour ne pas perdre.`] : []),
    "C'est le bilan de tous ses trades, pas les chances de gagner sur ce token.",
  ];
}

/** Ce qu'une mise peut perdre. Jamais « faible » : même un memecoin connu peut perdre presque tout. */
export function lossRisk(level: 1 | 2 | 3, lossPct: Facts["lossPct"], stake: number, unit: string, stopLossPct: number): Report["risk"] {
  const d = unit === "SOL" ? 0 : 2, m = `${fr(stake, 1 + d)} ${unit}`;
  return {
    level, title: `Risque de perte ${["", "MODÉRÉ", "ÉLEVÉ", "TRÈS ÉLEVÉ"][level]}`,
    lines: [
      lossPct === "no-route" ? "Tu ne pourrais pas revendre en ce moment : toute la mise serait bloquée."
        : lossPct === null ? "Coût d'une revente immédiate : non testé."
        : lossPct < 0.1 ? `Pour ${m} misé, revendre tout de suite ne coûte presque rien.`
        : `Pour ${m} misé, revendre tout de suite coûte environ ${fr(Math.max(0, stake * lossPct) / 100, 4 + d)} ${unit}.`,
      `Avec un stop à −${fr(stopLossPct)} %, la perte visée est d'environ ${fr((stake * stopLossPct) / 100, 3 + d)} ${unit}, mais elle peut être bien plus grande si le prix chute d'un coup.`,
      `Au pire, tu perds toute la mise : ${m}.`,
    ],
  };
}

const STAKE = 0.1;
export function judge(t: TokenInfo, f: Facts, cfg: Config["safety"], stopLossPct: number, now: number): Report {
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

  if (f.rug === null) add("warn", "RugCheck n'a pas répondu : risque de rug non vérifié");
  else if (f.rug) {
    const why = [...(f.rug.rugged ? ["déjà marqué comme rug"] : []), ...f.rug.dangers];
    add(f.rug.refused ? "bad" : "good", `RugCheck : ${f.rug.score}/100 de risque${why.length ? `, ${why.join(", ")}` : f.rug.refused ? "" : ". Aucun piège connu, mais le prix peut quand même s'écrouler"}`);
  }

  if (t.liquidity == null) add("warn", "Liquidité inconnue");
  else if (t.liquidity < cfg.minLiquidityUsd) add("bad", `Liquidité trop faible : ${fr(t.liquidity)} $ (minimum du bot : ${fr(cfg.minLiquidityUsd)} $)`);
  else add("good", `Liquidité : ${fr(t.liquidity)} $`);

  if (a?.topHoldersPercentage == null) add("warn", "Part des plus gros détenteurs inconnue");
  // Sur un token vérifié, ce sont souvent des plateformes d'échange.
  else add(a.topHoldersPercentage <= cfg.maxTop10Pct ? "good" : verified ? "warn" : "bad", `Les plus gros détenteurs ont ${fr(a.topHoldersPercentage, 1)} % des tokens`);
  const dev = a?.devBalancePercentage ?? 0;
  if (dev >= 0.1) add(dev > 5 ? "bad" : "warn", `Le créateur garde ${fr(dev, 1)} % des tokens`);
  const mints = a?.devMints ?? 0;
  if (mints >= 10 && mints <= PLATFORM_TOKENS) add("warn", `Le créateur a déjà lancé ${fr(mints)} tokens`);
  if (a?.isSus) add("bad", "Signalé comme suspect par Jupiter");
  if (t.holderCount != null) add(t.holderCount < 200 ? "warn" : "good", `${fr(t.holderCount)} détenteurs`);

  const minutes = (now - Date.parse(t.firstPool?.createdAt ?? t.createdAt ?? "")) / 60_000;
  if (Number.isFinite(minutes)) add(minutes < 1440 ? "warn" : "good", `Créé il y a ${age(minutes)}`);
  else add("warn", "Âge inconnu");
  const m5 = t.stats5m?.priceChange ?? 0, h1 = t.stats1h?.priceChange ?? 0, h24 = t.stats24h?.priceChange ?? 0;
  if (m5 <= -30 || h1 <= -50) add("bad", `Le prix s'écroule : ${fr(Math.min(m5, h1))} % en ${m5 <= h1 ? "5 min" : "1 h"}`);
  else if (h24 <= -60) add("bad", `Le prix a déjà perdu ${fr(-h24)} % en 24 h`);
  else if (m5 >= 50 || h1 >= 100) add("warn", `Déjà monté très vite : +${fr(Math.max(m5, h1))} % en ${m5 >= h1 ? "5 min" : "1 h"}`);

  if (!t.twitter && !t.website && !t.telegram) add("warn", "Aucun site ni réseau social indiqué sur Jupiter");
  else if (!verified) add("warn", /(?:x|twitter)\.com\/[^/]+\/status\//i.test(t.twitter ?? "")
    ? "Son lien X mène à un simple tweet, pas au compte d'un projet" : "Il a des liens, mais n'importe qui peut en mettre : ce n'est pas une preuve");
  if (f.buyers.length) add("good", `Acheté récemment par ${f.buyers.join(", ")}`);

  const danger = points.filter((p) => p.level === "bad").length, rank = { bad: 0, warn: 1, good: 2 };
  points.sort((x, y) => rank[x.level] - rank[y.level]);
  const change = (label: string, m: typeof t.stats1h) => (m?.priceChange == null ? [] : [{ label, value: `${m.priceChange >= 0.05 ? "+" : ""}${fr(Math.abs(m.priceChange) < 0.05 ? 0 : m.priceChange, 1)} %` }]);
  const usd = (label: string, n: number | null | undefined) => (n == null ? [] : [{ label, value: `${n < 0.01 && n > 0 ? n.toLocaleString("fr-FR", { maximumSignificantDigits: 3 }) : fr(n, n < 10 ? 2 : 0)} $` }]);
  const d = t.stats24h, warns = points.filter((p) => p.level === "warn").length;
  const details = [
    ...usd("Prix", t.usdPrice), ...usd("Capitalisation", t.mcap), ...usd("Liquidité", t.liquidity),
    ...change("Prix sur 5 min", t.stats5m), ...change("Prix sur 1 h", t.stats1h), ...change("Prix sur 6 h", t.stats6h), ...change("Prix sur 24 h", d),
    ...usd("Volume sur 24 h", d?.buyVolume == null && d?.sellVolume == null ? null : (d.buyVolume ?? 0) + (d.sellVolume ?? 0)),
    ...(d?.numBuys == null && d?.numSells == null ? [] : [{ label: "Achats / ventes sur 24 h", value: `${fr(d.numBuys ?? 0)} / ${fr(d.numSells ?? 0)}` }]),
    ...(d?.numTraders == null ? [] : [{ label: "Traders sur 24 h", value: fr(d.numTraders) }]),
    ...(t.holderCount == null ? [] : [{ label: "Détenteurs", value: fr(t.holderCount) }]),
    ...(t.organicScoreLabel ? [{ label: "Activité naturelle (Jupiter)", value: ({ low: "faible", medium: "moyenne", high: "forte" } as Record<string, string>)[t.organicScoreLabel] ?? "inconnue" }] : []),
    ...(f.rug ? [{ label: "Risque de rug (RugCheck)", value: `${f.rug.score} / 100` }] : []),
    ...(f.rug?.insidersPct == null ? [] : [{ label: "Tenu par des wallets liés", value: `${fr(f.rug.insidersPct, 1)} %` }]),
    ...(f.rug?.lockedPct == null ? [] : [{ label: "Liquidité bloquée", value: `${fr(f.rug.lockedPct, 1)} %` }]),
    ...(t.launchpad ? [{ label: "Lancé sur", value: clean(t.launchpad, 20) }] : []),
  ];
  const unknown = !f.others || !f.mint || f.lossPct === null || f.rug === null;
  const risk = danger >= 2 || (danger && !verified) || f.lossPct === "no-route" ? 3 : danger || unknown || !verified || warns >= 4 ? 2 : 1;
  return {
    risk: lossRisk(risk, f.lossPct, STAKE, "SOL", stopLossPct),
    record: record(f.results), details,
    mint: t.id, name: clean(t.name), symbol, mcap: t.mcap ?? null, creator: t.dev ?? null, verified, danger, points,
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
    r.advice, "", r.risk.title, ...r.risk.lines, "", ...r.record, "", ...r.details.map((d) => `${d.label} : ${d.value}`), "", ...r.points.map((p) => `${icon[p.level]} ${p.text}`), "", r.mint,
  ].join("\n");
}

export interface ScanDeps {
  jupiter: Pick<Jupiter, "tokens" | "buy" | "sell">;
  rpc: Pick<Rpc, "call">;
  safety: Config["safety"];
  stopLossPct: number;
  results: () => number[];
  buyers: (mint: string) => string[];
  rug?: (mint: string) => Promise<Rug & { refused: boolean }>;
  /** Vrai si le bot a une position ouverte : ses propres ventes passent d'abord. */
  trading: () => boolean;
}

/** Rend une fonction qui vérifie une CA. Ses erreurs sont des phrases à montrer telles quelles. */
export function createScanner(d: ScanDeps) {
  let busy = false;
  const search = async (q: string) => z.array(TokenInfo).parse(await d.jupiter.tokens(q));
  const roundTrip = async (ca: string): Promise<Facts["lossPct"]> => {
    if (d.trading()) return null;
    try { return (1 - await d.jupiter.sell(ca, await d.jupiter.buy(ca, STAKE)) / STAKE) * 100; }
    catch (e) { return e instanceof NoRouteError ? "no-route" : null; }
  };
  return async (text: string): Promise<Report> => {
    const ca = findCa(text);
    if (!ca && /0x[0-9a-fA-F]{40}/.test(text)) throw new Error("C'est une adresse Ethereum ou Robinhood. Choisis ce réseau en haut de la page de simulation, puis colle-la là-bas.");
    if (!ca) throw new Error("Je ne vois pas d'adresse de token Solana. Copie la CA en entier.");
    if (busy) throw new Error("Je vérifie déjà un token. Réessaie dans quelques secondes.");
    busy = true;
    try {
      const found = await search(ca).catch(() => { throw new Error("Jupiter ne répond pas. Réessaie dans une minute."); });
      const token = found.find((t) => t.id === ca);
      if (!token) throw new Error("Aucun token trouvé à cette adresse. Vérifie que c'est la CA, pas l'adresse d'un wallet ou d'une paire. S'il vient d'être créé, réessaie dans une minute.");
      const [others, mint, lossPct, rug] = await Promise.all([
        search(token.symbol).catch(() => null), getMintInfo(d.rpc, ca).catch(() => null), roundTrip(ca), d.rug?.(ca).catch(() => null),
      ]);
      return judge(token, { others, mint, lossPct, rug, buyers: d.buyers(ca), results: d.results() }, d.safety, d.stopLossPct, Date.now());
    } finally { busy = false; }
  };
}
