/** Sources publiques et gratuites du terminal, pour l'affichage seulement : le bot ne décide jamais avec. */
import { fetchJson, fetchText, RateLimiter } from "../http.ts";
import { despike, HOUR, parseChart } from "./data.ts";
import type { News } from "./news.ts";

const DAY = 24 * HOUR, UA = { headers: { "user-agent": "Mozilla/5.0" } };
const yahoo = new RateLimiter(300), google = new RateLimiter(400), kraken = new RateLimiter(1100), other = new RateLimiter(300);
const list = (x: unknown): any[] => (Array.isArray(x) ? x : []);

// --- Titres d'actualité : flux de Google Actualités, pour un usage personnel.
const NAMED: Record<string, string | undefined> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (s: string) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/gi, (all, d, x, n) => (n ? NAMED[n.toLowerCase()] ?? all : String.fromCodePoint(Math.min(0x10ffff, d ? Number(d) : parseInt(x, 16)))));
export function parseRss(xml: string): News[] {
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].flatMap(([, x]): News[] => {
    const tag = (n: string) => decode(x!.match(new RegExp(`<${n}(?: [^>]*)?>([\\s\\S]*?)</${n}>`))?.[1] ?? "").trim(), title = tag("title"), link = tag("link"), source = tag("source"), at = Date.parse(tag("pubDate"));
    if (!title || !/^https:\/\//.test(link) || !(at > 0)) return [];
    return [{ title: (source && title.endsWith(` - ${source}`) ? title.slice(0, -source.length - 3) : title).slice(0, 220), source: source.slice(0, 60), link, at, lang: "fr" }];
  });
}
const rss = async (label: string, path: string) => parseRss(await fetchText(label, `https://news.google.com/rss${path}${path.includes("?") ? "&" : "?"}hl=fr&gl=FR&ceid=FR:fr`, UA, { timeoutMs: 15_000, limiter: google }));
export const fetchWorld = () => rss("Infos du monde", "/headlines/section/topic/WORLD");
export const fetchSearch = (words: string) => rss(`Infos « ${words} »`, `/search?q=${encodeURIComponent(words)}`);

// --- Annonces économiques importantes, calendrier de Yahoo.
export interface Release { at: number; /** Faux si seule la journée est connue. */ timed: boolean; country: string; name: string; original: string; prior: string | null; actual: string | null }
const RELEASES: [RegExp, string][] = [
  [/fomc|fed funds/i, "Décision de la Fed sur les taux"], [/\becb\b/i, "Décision de la BCE sur les taux"], [/\bboe\b/i, "Décision de la Banque d'Angleterre"], [/\bboj\b|jp .*policy/i, "Décision de la Banque du Japon"], [/\bsnb\b/i, "Décision de la Banque nationale suisse"], [/boc rate/i, "Décision de la Banque du Canada"], [/rate decision|policy rate|bank rate|repo rate|prime rate|selic/i, "Décision sur les taux"],
  [/non-?farm/i, "Emplois créés en un mois (NFP)"], [/jobless|claims/i, "Nouveaux chômeurs inscrits"], [/unemployment|jobless rate/i, "Taux de chômage"], [/jolts|job openings/i, "Offres d'emploi"], [/adp/i, "Emplois du secteur privé (ADP)"], [/wage|earnings/i, "Salaires"], [/ism.*empl|empl.*idx/i, "Emploi vu par les entreprises (ISM)"], [/employment/i, "Emploi"],
  [/core.*pce|pce.*core/i, "Inflation PCE, sans énergie ni alimentation"], [/pce/i, "Inflation PCE"], [/cpi.*core|core.*cpi/i, "Inflation, sans énergie ni alimentation"], [/cpi|hicp|inflation/i, "Inflation"], [/ppi|producer/i, "Prix à la production"], [/import price/i, "Prix importés"],
  [/gdp/i, "Croissance (PIB)"], [/retail sales/i, "Ventes au détail"], [/ism.*(n-mfg|non-manuf|services)|services.*pmi/i, "Activité des services"], [/ism|pmi/i, "Activité des entreprises"], [/industrial (output|prod)|manufacturing output/i, "Production industrielle"], [/durable/i, "Commandes de biens durables"], [/factory orders|industrial orders/i, "Commandes à l'industrie"],
  [/mortgage rate/i, "Taux des crédits immobiliers"], [/mortgage|mba /i, "Demandes de crédits immobiliers"], [/housing|home|building permits/i, "Logement"], [/consumer conf|sentiment|gfk/i, "Moral des ménages"], [/zew|ifo|sentix|kof|tankan|business climate/i, "Moral des entreprises"], [/export/i, "Exportations"], [/import/i, "Importations"], [/trade/i, "Commerce extérieur"], [/personal (income|spending|consump)/i, "Revenus et dépenses des ménages"], [/crude|oil inv/i, "Stocks de pétrole"],
];
const OVER: [RegExp, string][] = [[/\bMM\b/, "sur 1 mois"], [/\bQQ\b/, "sur 3 mois"], [/\bYY\b/, "sur 1 an"]];
export function parseCalendar(raw: unknown): Release[] {
  const all = list((raw as any)?.finance?.result?.economicEvents).flatMap((d) => list(d?.records)).filter((r) => typeof r?.event === "string" && r.eventTime > 0);
  // Une annonce répétée plusieurs jours de suite n'a pas encore de date sûre : elle n'est pas montrée.
  const key = (r: any) => `${r.countryCode} ${r.event} ${r.period}`, dates = new Map<string, Set<number>>();
  for (const r of all) dates.set(key(r), (dates.get(key(r)) ?? new Set<number>()).add(r.eventTime));
  const text = (x: unknown) => (x === undefined || x === null || x === "" ? null : String(x).slice(0, 20));
  return all.filter((r, i) => dates.get(key(r))!.size === 1 && all.findIndex((x) => key(x) === key(r)) === i).map((r): Release => {
    const original = r.event.replace(/\s*\*\s*$/, "").slice(0, 80), known = RELEASES.find(([re]) => re.test(original))?.[1], over = known && !/Décision/.test(known) ? OVER.find(([re]) => re.test(original))?.[1] : undefined;
    return { at: r.eventTime, timed: r.eventTime % DAY !== 0, country: String(r.countryCode ?? "").slice(0, 2), name: known ? `${known}${over ? `, ${over}` : ""}` : original, original, prior: text(r.prior), actual: text(r.actual) };
  }).sort((a, b) => a.at - b.at);
}
export const fetchCalendar = async (now: number) => parseCalendar(await fetchJson("Calendrier économique",
  `https://query1.finance.yahoo.com/ws/screeners/v1/finance/calendar-events?countPerDay=100&economicEventsHighImportanceOnly=true&economicEventsRegionFilter=&modules=economicEvents&startDate=${now - DAY}&endDate=${now + 12 * DAY}&lang=en-US&region=US`, UA, { timeoutMs: 15_000, limiter: yahoo }));

// --- Prix de clôture par jour, sur une longue durée.
export type Daily = [at: number, close: number][];
export async function fetchDaily(label: string, symbol: string, from: number, now: number, limitPct = 35): Promise<Daily> {
  const c = parseChart(await fetchJson(label, `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?period1=${Math.floor(from / 1000)}&period2=${Math.floor(now / 1000)}&interval=1d`, UA, { timeoutMs: 25_000, limiter: yahoo }), DAY, 2 * HOUR); // minuit à Londres tombe la veille en été, d'où le décalage de 2 h
  return despike([...c.candles, ...(c.current ? [c.current] : [])], limitPct).map((b) => [b.t, b.c]);
}

// --- Paris des gros acteurs : rapport hebdomadaire de la CFTC, le régulateur américain des contrats à terme.
export interface Cot { id: string; name: string; at: number; /** Acheteurs moins vendeurs, en contrats, et la semaine d'avant. */ net: number; before: number | null; /** Part des acheteurs, en %. */ longPct: number; /** Place dans les 3 dernières années : 0 = jamais aussi vendeurs, 100 = jamais aussi acheteurs. */ index: number }
const COT: [id: string, name: string, code: string][] = [["or", "Or", "088691"], ["argent", "Argent (métal)", "084691"], ["petrole", "Pétrole", "067651"], ["btc", "Bitcoin", "133741"], ["eth", "Ethereum", "146021"], ["eurusd", "Euro", "099741"], ["gbpusd", "Livre", "096742"], ["usdjpy", "Yen", "097741"], ["dollar", "Dollar", "098662"], ["nasdaq", "Nasdaq", "20974+"], ["sp500", "S&P 500", "13874+"]];
export function parseCot(raw: unknown): Cot[] {
  return COT.flatMap(([id, name, code]): Cot[] => {
    const rows = list(raw).filter((r) => r?.cftc_contract_market_code === code).map((r) => ({ at: Date.parse(`${String(r.report_date_as_yyyy_mm_dd).slice(0, 10)}T00:00:00Z`), long: Number(r.noncomm_positions_long_all), short: Number(r.noncomm_positions_short_all) })).filter((r) => r.at > 0 && r.long >= 0 && r.short >= 0 && r.long + r.short > 0).sort((a, b) => a.at - b.at);
    const last = rows.at(-1), nets = rows.map((r) => r.long - r.short), lo = Math.min(...nets), hi = Math.max(...nets);
    // Moins d'un an de rapports : la place dans l'historique ne voudrait rien dire.
    if (!last || rows.length < 50 || hi === lo) return [];
    return [{ id, name, at: last.at, net: nets.at(-1)!, before: nets.at(-2) ?? null, longPct: (100 * last.long) / (last.long + last.short), index: (100 * (nets.at(-1)! - lo)) / (hi - lo) }];
  });
}
export async function fetchCot(now: number): Promise<Cot[]> {
  const q = new URLSearchParams({ $select: "cftc_contract_market_code,report_date_as_yyyy_mm_dd,noncomm_positions_long_all,noncomm_positions_short_all", $where: `cftc_contract_market_code in(${COT.map((x) => `'${x[2]}'`).join(",")}) AND report_date_as_yyyy_mm_dd > '${new Date(now - 3 * 365.25 * DAY).toISOString().slice(0, 10)}'`, $limit: "5000" });
  return parseCot(await fetchJson("CFTC", `https://publicreporting.cftc.gov/resource/6dca-aqww.json?${q}`, UA, { timeoutMs: 25_000, limiter: other }));
}

// --- Volatilité attendue par les options, sur Deribit.
export interface Surface { coin: string; price: number; at: number; /** Prix d'exercice, en % du prix à terme. */ strikes: number[]; /** Jours avant la fin de chaque série d'options. */ days: number[]; /** Volatilité par an, en %, une ligne par série. */ rows: number[][] }
const STRIKES = Array.from({ length: 13 }, (_, i) => 70 + 5 * i);
export function parseSurface(raw: unknown, coin: string, now: number): Surface {
  const by = new Map<number, { f: number; points: [k: number, iv: number][] }>();
  let price = 0;
  for (const x of list((raw as any)?.result)) {
    const [, date, strike, side] = String(x?.instrument_name).split("-"), end = Date.parse(`${date} 08:00 UTC`), f = x?.underlying_price, iv = x?.mark_iv, k = Number(strike);
    // Seulement les options pas encore gagnantes : ce sont les plus échangées. Cinq jours au moins avant la fin.
    if (!(end - now > 5 * DAY) || !(f > 0) || !(iv > 0) || !(k > 0) || (side === "C") !== k >= f) continue;
    if (!by.has(end)) by.set(end, { f, points: [] });
    by.get(end)!.points.push([(100 * k) / f, iv]); price ||= x.estimated_delivery_price;
  }
  const series = [...by].filter(([, s]) => s.points.length >= 6).sort((a, b) => a[0] - b[0]);
  if (series.length < 3) throw new Error("Deribit : pas assez d'options");
  return { coin, price, at: now, strikes: STRIKES, days: series.map(([end]) => Math.round((end - now) / DAY)), rows: series.map(([, s]) => { const p = s.points.sort((a, b) => a[0] - b[0]); return STRIKES.map((k) => between(p, k)); }) };
}
/** Valeur entre deux points connus. En dehors, le point le plus proche. */
function between(p: [number, number][], x: number): number {
  const i = p.findIndex((q) => q[0] >= x);
  if (i <= 0) return (i === 0 ? p[0]! : p.at(-1)!)[1];
  const [a, b] = [p[i - 1]!, p[i]!];
  return b[0] === a[0] ? b[1] : a[1] + ((b[1] - a[1]) * (x - a[0])) / (b[0] - a[0]);
}
export const fetchSurface = async (coin: string, now: number) => parseSurface(await fetchJson("Deribit", `https://www.deribit.com/api/v2/public/get_book_summary_by_currency?currency=${coin}&kind=option`, UA, { timeoutMs: 20_000, limiter: other }), coin, now);

// --- Vraies transactions des cryptos, sur Kraken.
export interface Deal { at: number; price: number; size: number; buy: boolean }
const PAIRS: Record<string, string> = { btc: "XBTUSD", eth: "ETHUSD", sol: "SOLUSD" };
export const hasDeals = (id: string) => Object.hasOwn(PAIRS, id);
export function parseDeals(raw: unknown): { deals: Deal[]; last: string } {
  const r = (raw as any)?.result, key = Object.keys(r ?? {}).find((k) => k !== "last");
  if (!key) throw new Error(`Kraken : ${String((raw as any)?.error?.[0] ?? "réponse vide").slice(0, 80)}`);
  return { deals: list(r[key]).map((x): Deal => ({ at: Math.round(x[2] * 1000), price: Number(x[0]), size: Number(x[1]), buy: x[3] === "b" })).filter((d) => d.at > 0 && d.price > 0 && d.size > 0), last: String(r.last ?? "") };
}
export const fetchDeals = async (id: string, since: string) => parseDeals(await fetchJson("Kraken", `https://api.kraken.com/0/public/Trades?pair=${PAIRS[id]}&count=1000&since=${since}`, UA, { timeoutMs: 15_000, limiter: kraken }));

// --- Chiffres des pays : Banque mondiale.
export const FIGURES = [["croissance", "NY.GDP.MKTP.KD.ZG"], ["inflation", "FP.CPI.TOTL.ZG"], ["chomage", "SL.UEM.TOTL.ZS"], ["echanges", "BN.CAB.XOKA.GD.ZS"], ["pib", "NY.GDP.MKTP.CD"], ["habitants", "SP.POP.TOTL"]] as const;
export type Figure = (typeof FIGURES)[number][0];
/** Par pays, puis par chiffre : [année, valeur], de la plus ancienne à la plus récente. */
export type Figures = Record<string, Partial<Record<Figure, [year: number, value: number][]>>>;
export function parseFigures(raw: unknown): Record<string, [number, number][]> {
  const out: Record<string, [number, number][]> = {};
  for (const x of list((raw as any)?.[1])) {
    const code = x?.country?.id, year = Number(x?.date);
    if (/^[A-Z]{2}$/.test(code) && year > 1990 && typeof x.value === "number") (out[code] ??= []).push([year, Number(x.value.toPrecision(5))]);
  }
  for (const l of Object.values(out)) l.sort((a, b) => a[0] - b[0]);
  if (!Object.keys(out).length) throw new Error("Banque mondiale : réponse vide");
  return out;
}
export async function fetchFigures(now: number): Promise<Figures> {
  const out: Figures = {}, year = new Date(now).getUTCFullYear();
  for (const [name, code] of FIGURES) for (const [country, l] of Object.entries(parseFigures(await fetchJson("Banque mondiale", `https://api.worldbank.org/v2/country/all/indicator/${code}?format=json&per_page=20000&date=${year - 21}:${year}`, UA, { timeoutMs: 40_000, limiter: other })))) (out[country] ??= {})[name] = l;
  return out;
}
