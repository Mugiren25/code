/** Titres d'actualité par marché, pour l'affichage seulement : le bot ne décide jamais avec. */
import { fetchJson, RateLimiter } from "../http.ts";
import type { Market } from "./data.ts";

export interface News { title: string; source: string; link: string; at: number }
/** Recherche en français, puis en anglais. Pour les cryptos, Yahoo n'a presque rien en français. */
const WORDS: Record<string, [string | null, string]> = {
  or: ["GC=F", "gold price"], argent: ["SI=F", "silver price"], petrole: ["CL=F", "crude oil"], btc: [null, "bitcoin"], eth: [null, "ethereum"], sol: [null, "solana"],
  eurusd: ["EUR=X", "euro dollar"], gbpusd: ["GBP=X", "pound sterling"], usdjpy: ["JPY=X", "yen dollar"], nasdaq: ["^IXIC", "nasdaq 100"],
};
const limiter = new RateLimiter(300);

export function parseNews(raw: unknown): News[] {
  const list = (raw as any)?.news;
  return (Array.isArray(list) ? list : []).flatMap((n: any): News[] => {
    if (typeof n?.title !== "string" || typeof n.link !== "string" || !/^https:\/\//.test(n.link) || !(n.providerPublishTime > 0)) return [];
    return [{ title: n.title.slice(0, 220), source: String(n.publisher ?? "").slice(0, 60), link: n.link, at: n.providerPublishTime * 1000 }];
  });
}
/** En français d'abord, complété en anglais s'il y a moins de 4 titres. */
export async function fetchNews(m: Market): Promise<News[]> {
  const [fr, en] = WORDS[m.id]!, ask = async (q: string, lang: string) => parseNews(await fetchJson(`Actualités ${m.name}`,
    `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&newsCount=10&quotesCount=0&${lang}`, { headers: { "user-agent": "Mozilla/5.0" } }, { timeoutMs: 15_000, limiter }));
  const first = fr ? await ask(fr, "lang=fr-FR&region=FR") : [], all = first.length >= 4 ? first : [...first, ...await ask(en, "lang=en-US&region=US")];
  return [...new Map(all.map((n) => [n.link, n])).values()].sort((a, b) => b.at - a.at).slice(0, 12);
}
