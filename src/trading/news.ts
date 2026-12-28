/** Titres d'actualité par marché, pour l'affichage seulement : le bot ne décide jamais avec. */
import { fetchJson, RateLimiter } from "../http.ts";
import type { Market } from "./data.ts";

export type Lang = "fr" | "en";
export interface News { title: string; source: string; link: string; at: number; lang: Lang }
/** `fr` = codes boursiers dont Yahoo a des articles en français, `en` = secours en anglais. Un article n'est gardé que si son titre parle du sujet. */
interface Topic { fr: string[]; en: string; words: Record<Lang, RegExp> }
const CRYPTO = /bitcoin|\bbtc\b|crypto/i, topic = (fr: string[], en: string, frWords: RegExp, enWords = frWords): Topic => ({ fr, en, words: { fr: frWords, en: enWords } });
const TOPICS: Record<string, Topic> = {
  or: topic(["GC=F"], "GC=F", /\bor\b|lingot|métaux précieux/i, /\bgold\b|bullion|precious metal/i),
  argent: topic(["SI=F"], "SI=F", /\bargent\b|\bor\b|métaux précieux/i, /\bsilver\b|precious metal/i),
  petrole: topic(["CL=F"], "CL=F", /pétrol|\bbrut\b|brent|\bopep|ormuz|baril/i, /\boil\b|crude|brent|\bopec|hormuz/i),
  // Bitcoin, Ethereum et Solana n'ont pas d'article à leur nom : on passe par des sociétés cotées du secteur.
  btc: topic(["IBIT", "MSTR", "COIN"], "bitcoin", CRYPTO),
  eth: topic(["BMNR", "COIN", "MSTR"], "ethereum", /ethereum|\beth(er)?\b|crypto|altcoin/i),
  sol: topic(["COIN", "MSTR", "IBIT"], "solana", /solana|crypto|altcoin|bitcoin/i),
  eurusd: topic(["EUR=X"], "EURUSD=X", /\beuro\b|\bbce\b|dollar|devise|\bfed\b/i, /\beuro?\b|\becb\b|dollar|\bfed\b/i),
  gbpusd: topic(["GBP=X"], "GBPUSD=X", /livre|sterling|\bboe\b|angleterre|royaume-uni|dollar|devise/i, /pound|sterling|\bboe\b|\bgbp\b|dollar/i),
  usdjpy: topic(["JPY=X"], "JPY=X", /\byen\b|japon|\bboj\b|dollar|devise/i, /\byen\b|japan|\bboj\b|\bjpy\b|dollar/i),
  nasdaq: topic(["^IXIC"], "nasdaq", /nasdaq|wall street|\bpuces\b|semi-conducteur|\btech|nvidia|\bfed\b/i, /nasdaq|wall street|stock market|\btech\b|nvidia|\bfed\b/i),
  sp500: topic(["^GSPC"], "S&P 500", /s&p|wall street|bourse de new york|actions américaines|\bfed\b/i, /s&p|wall street|stock market|\bfed\b/i),
};
const limiter = new RateLimiter(300), RECENT = 21 * 86_400_000;

export function parseNews(raw: unknown, lang: Lang): News[] {
  const list = (raw as any)?.news;
  return (Array.isArray(list) ? list : []).flatMap((n: any): News[] => {
    if (typeof n?.title !== "string" || typeof n.link !== "string" || !/^https:\/\//.test(n.link) || !(n.providerPublishTime > 0)) return [];
    return [{ title: n.title.slice(0, 220), source: String(n.publisher ?? "").trim().slice(0, 60), link: n.link, at: n.providerPublishTime * 1000, lang }];
  });
}
/** Articles récents qui parlent de ce marché, sans doublon, le français d'abord. */
export function pickNews(list: News[], market: string, now: number): News[] {
  const { words } = TOPICS[market]!, about = list.filter((n) => now - n.at < RECENT && words[n.lang].test(n.title));
  about.sort((a, b) => (a.lang === b.lang ? b.at - a.at : a.lang === "fr" ? -1 : 1));
  return about.filter((n, i) => about.findIndex((x) => x.link === n.link || x.title === n.title) === i).slice(0, 12);
}
export async function fetchNews(m: Market, now = Date.now()): Promise<News[]> {
  const { fr, en } = TOPICS[m.id]!, all: News[] = [];
  let problem: unknown;
  const read = async (q: string, lang: Lang) => {
    try {
      all.push(...parseNews(await fetchJson(`Actualités ${m.name}`, `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&newsCount=20&quotesCount=0&${lang === "fr" ? "lang=fr-FR&region=FR" : "lang=en-US&region=US"}`,
        { headers: { "user-agent": "Mozilla/5.0" } }, { timeoutMs: 15_000, limiter }), lang));
    } catch (e) { problem = e; }
  };
  await Promise.all(fr.map((q) => read(q, "fr")));
  if (pickNews(all, m.id, now).length < 5) await read(en, "en");
  if (!all.length && problem) throw problem;
  return pickNews(all, m.id, now);
}
