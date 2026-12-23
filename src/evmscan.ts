/** Vérifie une CA sur Ethereum ou Robinhood Chain. Ne déclenche jamais d'achat. */
import { z } from "zod";
import { pastLimiter } from "./charts.ts";
import type { Config } from "./config.ts";
import { CHAINS, DEAD, holding, MAX_TAX_PCT, type EvmChain, type EvmMarket, type Security } from "./evm.ts";
import { fetchJson } from "./http.ts";
import { dexLimiter, NoRouteError } from "./market.ts";
import { age, clean, findCa, fr, lossRisk, record, type Facts, type Report } from "./scan.ts";

const num = z.number().nullable().optional(), str = z.string().nullable().optional();
const count = z.object({ buys: num, sells: num }).nullable().optional();
const Token = z.object({
  chainId: z.string(), baseToken: z.object({ address: z.string(), name: z.string(), symbol: z.string() }), priceUsd: z.coerce.number().nullable().optional(),
  txns: z.object({ h24: count }).nullable().optional(), volume: z.object({ h24: num }).nullable().optional(),
  priceChange: z.object({ m5: num, h1: num, h6: num, h24: num }).nullable().optional(),
  liquidity: z.object({ usd: num }).nullable().optional(), fdv: num, marketCap: num, pairCreatedAt: num, dexId: str,
  info: z.object({ websites: z.array(z.unknown()).nullable().optional(), socials: z.array(z.unknown()).nullable().optional() }).nullable().optional(),
});
export type DexToken = z.infer<typeof Token>;

const HEX = "(?<![0-9a-zA-Z])0x[0-9a-fA-F]";
/** Adresse de token, ou de paire quand le texte est un lien DexScreener (64 caractères sur Uniswap v4). */
export const findEvmCa = (text: string): string | null => new RegExp(`${HEX}{64}(?![0-9a-zA-Z])|${HEX}{40}(?![0-9a-zA-Z])`).exec(text)?.[0].toLowerCase() ?? null;

export interface EvmFacts {
  /** Référencé sur CoinGecko à cette adresse. null = pas pu vérifier. */
  listed: boolean | null;
  security: Security | null;
  /** Tokens du même réseau avec le même symbole. null = recherche ratée. */
  others: DexToken[] | null;
  lossPct: Facts["lossPct"];
  buyers: string[];
  results: number[];
}

export function judgeEvm(t: DexToken, f: EvmFacts, chain: Pick<EvmChain, "unit" | "name" | "position">, cfg: Config["safety"], stopLossPct: number, now: number): Report {
  const points: Report["points"] = [], add = (level: "good" | "warn" | "bad", text: string) => points.push({ level, text });
  const verified = f.listed === true, symbol = clean(t.baseToken.symbol, 15), id = t.baseToken.address.toLowerCase(), liquidity = t.liquidity?.usd ?? null, s = f.security;
  add(verified ? "good" : "warn", verified ? "Référencé sur CoinGecko à cette adresse" : f.listed === false ? "Pas référencé sur CoinGecko" : "CoinGecko n'a pas répondu : je ne sais pas si ce token est référencé");

  const same = (f.others ?? []).filter((o) => o.baseToken.address.toLowerCase() !== id && o.baseToken.symbol.trim().toUpperCase() === t.baseToken.symbol.trim().toUpperCase());
  const biggest = same.reduce<DexToken | null>((m, o) => ((o.liquidity?.usd ?? 0) > (m?.liquidity?.usd ?? 0) ? o : m), null);
  if (!f.others) add("warn", "Copies non recherchées : DexScreener n'a pas répondu");
  else if (!verified && biggest && (biggest.liquidity?.usd ?? 0) > (liquidity ?? 0)) add("bad", `Copie possible : un autre ${symbol} a plus de liquidité (${clean(biggest.baseToken.name)}, ${biggest.baseToken.address})`);
  else if (same.length) add(verified ? "good" : "warn", "D'autres tokens ont le même symbole : compare bien l'adresse");
  else add("good", "Pas de copie dans les premiers résultats de DexScreener sur ce réseau");

  const blocked = s?.is_honeypot === "1" || s?.cannot_sell_all === "1";
  if (!s) add("warn", "Contrat non vérifié : GoPlus ne connaît pas ce token ou n'a pas répondu");
  else {
    if (blocked) add("bad", "Piège : tu pourrais acheter mais pas tout revendre (honeypot)");
    else if (s.is_honeypot === "0") add("good", "La revente n'est pas bloquée d'après GoPlus");
    else add("warn", "Revente impossible à vérifier : GoPlus n'a pas encore testé ce token");
    if (s.cannot_buy === "1") add("bad", "Les achats sont bloqués");
    add(s.is_open_source === "1" ? "good" : "bad", s.is_open_source === "1" ? "Le code du token est public" : "Le code du token est caché");
    // Sans propriétaire, plus personne ne peut se servir de ces fonctions, sauf s'il est caché ou peut revenir.
    const gone = !!s.owner_address && DEAD.test(s.owner_address) && s.hidden_owner !== "1" && s.can_take_back_ownership !== "1";
    const powers = ([["is_mintable", "créer des tokens"], ["transfer_pausable", "geler les échanges"], ["is_blacklisted", "bloquer des wallets"], ["owner_change_balance", "modifier les soldes"], ["slippage_modifiable", "changer la taxe"]] as const).filter(([k]) => s[k] === "1").map(([, w]) => w);
    if (powers.length) add(gone ? "warn" : "bad", gone ? `Le contrat permettait de ${powers.join(", ")}, mais le créateur a abandonné ses droits` : `Le créateur peut encore ${powers.join(", ")}`);
    else if (s.is_mintable === "0") add("good", "Aucun droit dangereux trouvé pour le créateur");
    else add("warn", "Droits du créateur inconnus");
    if (s.hidden_owner === "1") add("bad", "Le vrai propriétaire du contrat est caché");
    if (s.can_take_back_ownership === "1") add("bad", "Le créateur peut reprendre le contrôle du contrat");
    if (s.selfdestruct === "1") add("bad", "Le contrat peut être détruit");
    if (s.is_proxy === "1") add("warn", "Le code du contrat peut être remplacé après coup");
    if (Number(s.honeypot_with_same_creator) > 0) add("bad", "Ce créateur a déjà fait un token piège");
    const [buy, sell] = [s.buy_tax, s.sell_tax].map((x) => (x ? Number(x) * 100 : NaN)) as [number, number];
    if (Number.isNaN(buy) || Number.isNaN(sell)) add("warn", "Taxe d'achat ou de vente inconnue");
    else add(Math.max(buy, sell) > MAX_TAX_PCT ? "bad" : Math.max(buy, sell) > 0 ? "warn" : "good", Math.max(buy, sell) > 0 ? `Taxe : ${fr(buy, 1)} % à l'achat, ${fr(sell, 1)} % à la vente` : "Aucune taxe à l'achat ni à la vente");
    if (!s.holders?.length) add("warn", "Part des plus gros détenteurs inconnue");
    else {
      const h = holding(s), high = h.biggest > cfg.maxSingleHolderPct || h.top10 > cfg.maxTop10Pct;
      // Sur un token connu, ce sont souvent des plateformes d'échange.
      add(!high ? "good" : verified ? "warn" : "bad", `Le plus gros wallet a ${fr(h.biggest, 1)} % des tokens, les plus gros ensemble ${fr(h.top10, 1)} %`);
    }
    const dev = (Number(s.creator_percent) || 0) * 100;
    if (dev >= 0.1) add(dev > 5 ? "bad" : "warn", `Le créateur garde ${fr(dev, 1)} % des tokens`);
    if (s.holder_count) add(Number(s.holder_count) < 200 ? "warn" : "good", `${fr(Number(s.holder_count))} détenteurs`);
  }

  if (f.lossPct === "no-route") { if (!blocked) add("bad", "Aucune pool pour le revendre en ce moment"); }
  else if (f.lossPct === null) add("warn", "Coût de revente non calculé");
  else add(f.lossPct > cfg.maxRoundTripLossPct ? "bad" : s?.buy_tax && s.sell_tax ? "good" : "warn", `Acheter puis revendre ${fr(chain.position, 3)} ${chain.unit} tout de suite coûte environ ${fr(Math.max(0, f.lossPct), 1)} % (estimation${s?.buy_tax && s.sell_tax ? "" : ", sans compter une éventuelle taxe"})`);

  if (liquidity === null) add("warn", "Liquidité inconnue");
  else if (liquidity < cfg.minLiquidityUsd) add("bad", `Liquidité trop faible : ${fr(liquidity)} $ (minimum du bot : ${fr(cfg.minLiquidityUsd)} $)`);
  else add("good", `Liquidité : ${fr(liquidity)} $`);
  if (!verified) add("warn", "Liquidité bloquée ou non : pas vérifié. Si elle ne l'est pas, elle peut être retirée d'un coup");

  const minutes = t.pairCreatedAt ? (now - t.pairCreatedAt) / 60_000 : NaN;
  if (Number.isFinite(minutes)) add(minutes < 1440 ? "warn" : "good", `Sa plus grosse pool a été créée il y a ${age(minutes)}`);
  else add("warn", "Âge inconnu");
  const p = t.priceChange, m5 = p?.m5 ?? 0, h1 = p?.h1 ?? 0, h24 = p?.h24 ?? 0;
  if (m5 <= -30 || h1 <= -50) add("bad", `Le prix s'écroule : ${fr(Math.min(m5, h1))} % en ${m5 <= h1 ? "5 min" : "1 h"}`);
  else if (h24 <= -60) add("bad", `Le prix a déjà perdu ${fr(-h24)} % en 24 h`);
  else if (m5 >= 50 || h1 >= 100) add("warn", `Déjà monté très vite : +${fr(Math.max(m5, h1))} % en ${m5 >= h1 ? "5 min" : "1 h"}`);
  else if (h24 >= 300) add("warn", `Déjà monté très vite : +${fr(h24)} % en 24 h`);
  if (!verified) add("warn", t.info?.websites?.length || t.info?.socials?.length ? "Il a des liens, mais n'importe qui peut en mettre : ce n'est pas une preuve" : "Aucun site ni réseau social indiqué sur DexScreener");
  if (f.buyers.length) add("good", `Acheté récemment par ${f.buyers.join(", ")}`);

  const danger = points.filter((x) => x.level === "bad").length, rank = { bad: 0, warn: 1, good: 2 };
  points.sort((x, y) => rank[x.level] - rank[y.level]);
  const usd = (label: string, n: number | null | undefined) => (n == null ? [] : [{ label, value: `${n < 0.01 && n > 0 ? n.toLocaleString("fr-FR", { maximumSignificantDigits: 3 }) : fr(n, n < 10 ? 2 : 0)} $` }]);
  const change = (label: string, n: number | null | undefined) => (n == null ? [] : [{ label, value: `${n >= 0.05 ? "+" : ""}${fr(Math.abs(n) < 0.05 ? 0 : n, 1)} %` }]);
  const mcap = t.marketCap ?? t.fdv ?? null, d = t.txns?.h24;
  const details = [
    ...usd("Prix", t.priceUsd), ...usd("Capitalisation", mcap), ...usd("Liquidité", liquidity),
    ...change("Prix sur 5 min", p?.m5), ...change("Prix sur 1 h", p?.h1), ...change("Prix sur 6 h", p?.h6), ...change("Prix sur 24 h", p?.h24),
    ...usd("Volume sur 24 h", t.volume?.h24), ...(d ? [{ label: "Achats / ventes sur 24 h", value: `${fr(d.buys ?? 0)} / ${fr(d.sells ?? 0)}` }] : []),
    ...(s?.holder_count ? [{ label: "Détenteurs", value: fr(Number(s.holder_count)) }] : []),
    { label: "Réseau", value: chain.name },
  ];
  const untested = !s || (s.is_honeypot !== "0" && s.is_honeypot !== "1"), unknown = f.listed === null || !f.others || untested || f.lossPct === null;
  const level = blocked || danger >= 2 || (danger && !verified) || f.lossPct === "no-route" ? 3 : danger || unknown || !verified ? 2 : 1;
  return {
    mint: id, name: clean(t.baseToken.name), symbol, mcap, creator: s?.creator_address ?? null, verified, danger, points, details,
    risk: lossRisk(level, blocked ? "no-route" : f.lossPct, chain.position, chain.unit, stopLossPct), record: record(f.results, chain.unit),
    title: verified ? `VÉRIFIÉ${danger ? ", mais attention" : ""}` : danger ? "PAS VÉRIFIÉ, risqué" : f.listed === null ? "VÉRIFICATION INCOMPLÈTE" : "PAS VÉRIFIÉ",
    advice: danger ? `${danger} gros point(s) rouge(s). Mieux vaut ne pas acheter.`
      : unknown ? "Pas de point rouge, mais une partie des vérifications a échoué. Réessaie avant de décider."
      : verified ? "CoinGecko référence ce token. Ça ne dit pas que son prix va monter."
      : "Pas de point rouge, mais rien ne prouve qu'il est officiel.",
  };
}

const best = (list: DexToken[]) => [...list].sort((a, b) => (b.liquidity?.usd ?? -1) - (a.liquidity?.usd ?? -1))[0];
const dex = async (path: string) => {
  const raw = await fetchJson("DexScreener", `https://api.dexscreener.com/${path}`, {}, { limiter: dexLimiter });
  const list = Array.isArray(raw) ? raw : z.object({ pairs: z.array(z.unknown()).nullable().optional() }).parse(raw).pairs ?? [];
  return list.flatMap((p) => { const r = Token.safeParse(p); return r.success ? [r.data] : []; });
};
const tokenOn = async (chain: EvmChain, ca: string) => best((await dex(`tokens/v1/${chain.dex}/${ca}`)).filter((p) => p.baseToken.address.toLowerCase() === ca));
async function isListed(chain: EvmChain, ca: string): Promise<boolean> {
  const r = z.object({ data: z.object({ attributes: z.object({ coingecko_coin_id: str }) }) }).parse(
    await fetchJson("GeckoTerminal", `https://api.geckoterminal.com/api/v2/networks/${chain.gecko}/tokens/${ca}`, {}, { limiter: pastLimiter }));
  return !!r.data.attributes.coingecko_coin_id;
}

export class NotFoundError extends Error {}
export interface EvmScanDeps { chain: EvmChain; market: Pick<EvmMarket, "security" | "buy" | "sell">; safety: Config["safety"]; stopLossPct: number; results: () => number[]; buyers: (ca: string) => string[] }

/** Rend une fonction qui vérifie une CA. Ses erreurs sont des phrases à montrer telles quelles. */
export function createEvmScanner(d: EvmScanDeps) {
  const { chain, market } = d;
  let busy = false;
  const roundTrip = async (ca: string): Promise<Facts["lossPct"]> => {
    try { return (1 - await market.sell(ca, await market.buy(ca, chain.position)) / chain.position) * 100; }
    catch (e) { return e instanceof NoRouteError ? "no-route" : null; }
  };
  return async (text: string): Promise<Report> => {
    let ca = findEvmCa(text);
    if (!ca && findCa(text)) throw new Error("C'est une adresse Solana. Choisis Solana en haut de la page, puis colle-la là-bas.");
    if (!ca) throw new Error("Je ne vois pas d'adresse de token. Copie la CA en entier : elle commence par 0x et fait 42 caractères.");
    if (busy) throw new Error("Je vérifie déjà un token. Réessaie dans quelques secondes.");
    busy = true;
    try {
      const down = () => { throw new Error("DexScreener ne répond pas. Réessaie dans une minute."); };
      let token = ca.length === 42 ? await tokenOn(chain, ca).catch(down) : undefined;
      // Un lien DexScreener contient l'adresse de la paire, pas celle du token.
      if (!token) token = best(await dex(`latest/dex/pairs/${chain.dex}/${ca}`).catch(down));
      if (!token) {
        for (const o of CHAINS) if (o !== chain && ca.length === 42 && await tokenOn(o, ca).catch(() => undefined)) throw new NotFoundError(`Ce token n'est pas sur ${chain.name}, il est sur ${o.name}. Choisis ${o.name} en haut de la page.`);
        throw new NotFoundError(`Aucun token échangé à cette adresse sur ${chain.name}. Vérifie que c'est la CA, pas l'adresse d'un wallet. S'il vient d'être créé, réessaie dans une minute.`);
      }
      ca = token.baseToken.address.toLowerCase();
      const symbol = token.baseToken.symbol;
      const [security, listed, others] = await Promise.all([
        market.security(ca).catch(() => null), isListed(chain, ca).catch(() => null),
        dex(`latest/dex/search?q=${encodeURIComponent(`${symbol} ${chain.dex}`)}`).then((l) => l.filter((o) => o.chainId === chain.dex)).catch(() => null),
      ]);
      const lossPct = await roundTrip(ca); // après la sécurité, qui donne les taxes
      return judgeEvm(token, { listed: listed ?? (security?.trust_list === "1" ? true : null), security, others, lossPct, buyers: d.buyers(ca), results: d.results() }, chain, d.safety, d.stopLossPct, Date.now());
    } finally { busy = false; }
  };
}
