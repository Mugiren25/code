/** Données du terminal : lues seulement quand un écran les demande, puis gardées un moment. Affichage seulement, le bot ne décide jamais avec. */
import { readFileSync } from "node:fs";
import { writeSafe } from "../store.ts";
import type { Series } from "./analysis.ts";
import { citedIn, countryName } from "./countries.ts";
import { HOUR, MARKETS, marketOf, SUSPECT, type Quote } from "./data.ts";
import type { News } from "./news.ts";
import { daily } from "./slow.ts";
import * as web from "./sources.ts";
import type { Daily, Deal, Figures } from "./sources.ts";
import { correlation, distribution, gains, seasons, SPANS, summary } from "./stats.ts";
import { errText } from "./text.ts";

const MIN = 60_000, DAY = 24 * HOUR;
/** Mesures de peur, taux et dollar : nom, code Yahoo, unité, et ce que ça veut dire. */
const RATES: [id: string, name: string, symbol: string, unit: string, help: string][] = [
  ["vix", "Peur à Wall Street (VIX)", "^VIX", "", "Sous 15 : calme. Au-dessus de 25 : nerveux."],
  ["gvz", "Peur sur l'or (GVZ)", "^GVZ", "", "Plus c'est haut, plus l'or bouge fort."],
  ["ovx", "Peur sur le pétrole (OVX)", "^OVX", "", "Plus c'est haut, plus le pétrole bouge fort."],
  ["dollar", "Dollar contre 6 monnaies", "DX-Y.NYB", "", "Quand il monte, l'or et l'euro ont souvent du mal."],
  ["us3m", "Taux américain, 3 mois", "^IRX", "%", "Suit les décisions de la Fed."],
  ["us5a", "Taux américain, 5 ans", "^FVX", "%", ""],
  ["us10a", "Taux américain, 10 ans", "^TNX", "%", "Le plus regardé au monde. Sa hausse pèse sur la Bourse et l'or."],
  ["us30a", "Taux américain, 30 ans", "^TYX", "%", ""],
];
const CURVE: [name: string, id: string][] = [["3 mois", "us3m"], ["5 ans", "us5a"], ["10 ans", "us10a"], ["30 ans", "us30a"]];
/** Titres de marché gardés pour la bande du haut : sans les pages de cotation ni les annonces. */
const MARKET_NEWS = `("Wall Street" OR "la Fed" OR BCE OR "prix du pétrole" OR "cours de l'or" OR bitcoin OR inflation OR "droits de douane") when:1d`;
const ABOUT = /\bfed\b|\bbce\b|wall street|pétrole|\bbrent\b|cours de l['’]or|once d['’]or|\bl['’]or\b|bitcoin|crypto|nasdaq|inflation|droits de douane|taux directeur|dollar/i, NOISE = /cours action|cotation|immobilier à|million dollar|horoscope|\ben direct\b/i;

type Sources = Pick<typeof web, "fetchWorld" | "fetchSearch" | "fetchCalendar" | "fetchCot" | "fetchSurface" | "fetchDeals" | "fetchFigures" | "fetchDaily">;
export interface TerminalDeps { now(): number; log(t: string): void; /** Fichier des chiffres des pays. */ path: string; book: ReadonlyMap<string, Series>; quotes: ReadonlyMap<string, Quote>; sources?: Partial<Sources> }
interface Flow { last: string; from: number; deals: Deal[] }

export class Terminal {
  private d: TerminalDeps;
  private from: Sources;
  /** `at` = dernier essai, `read` = dernière lecture réussie. */
  private kept = new Map<string, { at: number; read: number; value: unknown }>();
  private asking = new Map<string, Promise<unknown>>();
  private flows = new Map<string, Flow>();
  constructor(d: TerminalDeps) { this.d = d; this.from = { ...web, ...d.sources }; }

  /** Lit une source au plus une fois par `ms`, même si plusieurs panneaux la demandent. En panne, un nouvel essai se fait une minute plus tard. L'ancienne valeur reste affichée au plus 4 fois `ms`, ou une heure : après, le panneau dit qu'il est en panne. */
  private async once<T>(key: string, ms: number, read: () => Promise<T>): Promise<T> {
    const had = this.kept.get(key), now = this.d.now();
    if (had && now - had.at < ms) return had.value as T;
    if (!this.asking.has(key)) this.asking.set(key, read().then((value) => { const at = this.d.now(); this.kept.set(key, { at, read: at, value }); return value; }).catch((e) => {
      this.d.log(`[terminal] ${errText(e)}`);
      if (!had || now - had.read > Math.max(4 * ms, HOUR)) throw e;
      had.at = now - ms + MIN; return had.value;
    }).finally(() => this.asking.delete(key)));
    return this.asking.get(key) as Promise<T>;
  }
  private market(id: string) { const m = MARKETS.find((x) => x.id === id); if (!m) throw new Error("Marché inconnu."); return m; }

  private world() { return this.once("monde", 5 * MIN, () => this.from.fetchWorld()); }
  private markets() { return this.once("marchés", 5 * MIN, async () => (await this.from.fetchSearch(MARKET_NEWS)).filter((n) => ABOUT.test(n.title) && !NOISE.test(n.title))); }
  /** Titres de la bande rouge : le monde et les marchés, du plus récent au plus ancien. Une des deux sources suffit. */
  async headlines(): Promise<News[]> {
    const got = await Promise.allSettled([this.world(), this.markets()]);
    if (got.every((x) => x.status === "rejected")) throw (got[0] as PromiseRejectedResult).reason;
    return unique(got.flatMap((x) => (x.status === "fulfilled" ? fresh(x.value, this.d.now(), 1.5).slice(0, 10) : []))).sort((a, b) => b.at - a.at);
  }
  /** Titres du monde, pays les plus cités, et pays cités ensemble dans un même titre. `codes` = pays de la carte. */
  async globe(codes: string[]) {
    const news = unique(fresh(await this.world(), this.d.now(), 3)), n = new Map<string, number>(), pairs = new Map<string, number>(), add = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);
    const list = news.map((x) => ({ ...x, countries: citedIn(x.title, codes) }));
    for (const { countries: c } of list) { c.forEach((k) => add(n, k)); c.forEach((a, i) => c.slice(i + 1).forEach((b) => add(pairs, `${a} ${b}`))); }
    return { news: list, cited: [...n].sort((a, b) => b[1] - a[1]).map(([code, count]) => ({ code, name: countryName(code), n: count })), links: [...pairs].map(([k, count]) => ({ a: k.slice(0, 2), b: k.slice(3), n: count })) };
  }
  calendar() { return this.once("calendrier", HOUR, () => this.from.fetchCalendar(this.d.now())); }
  async country(code: string) {
    if (!/^[A-Z]{2}$/.test(code)) throw new Error("Pays inconnu.");
    const name = countryName(code), [news, figures] = await Promise.allSettled([this.once(`infos ${code}`, 10 * MIN, () => this.from.fetchSearch(`${name} when:7d`)), this.figures()]), now = this.d.now();
    return { code, name, news: news.status === "fulfilled" ? unique(fresh(news.value, now, 7).filter((x) => citedIn(x.title, [code]).length)).sort((a, b) => b.at - a.at).slice(0, 20) : null, figures: figures.status === "fulfilled" ? figures.value[code] ?? {} : null };
  }
  /** Chiffres de tous les pays, gardés 14 jours sur le disque : la source en publie de nouveaux quelques fois par an. */
  figures(): Promise<Figures> {
    return this.once("pays", 14 * DAY, async () => {
      try { const x = JSON.parse(readFileSync(this.d.path, "utf8")); if (this.d.now() - x.at < 14 * DAY && x.figures.FR) return x.figures as Figures; } catch { /* pas encore lus */ }
      const figures = await this.from.fetchFigures(this.d.now());
      writeSafe(this.d.path, JSON.stringify({ at: this.d.now(), figures }));
      return figures;
    });
  }

  /** Clôtures par jour depuis le début, pour un marché. */
  private long(id: string): Promise<Daily> { const m = this.market(id); return this.once(`long ${id}`, 12 * HOUR, () => this.from.fetchDaily(m.name, m.yahoo, 0, this.d.now(), SUSPECT[m.group])); }
  async distribution(id: string) { const d = await this.long(id), now = this.d.now(); return distribution(d.filter(([t]) => t > now - 6 * 365 * DAY)); }
  async seasons(id: string) { return seasons(await this.long(id)); }
  gains() {
    return { spans: SPANS.map((x) => x[0]), rows: MARKETS.map((m) => { const q = this.d.quotes.get(m.id), c = this.d.book.get(m.id)?.c; return { id: m.id, name: m.name, values: q && c ? gains(c, q.price, q.at) : SPANS.map(() => null) }; }) };
  }
  /** Le week-end des cryptos est compté avec lundi : ainsi tous les marchés ont les mêmes journées. */
  correlations() {
    const days = MARKETS.map((m): Daily => daily(this.d.book.get(m.id)?.c ?? [], "matières").slice(0, -1).slice(-130).map((b) => [b.t, b.c]));
    return { names: MARKETS.map((m) => m.name), rows: days.map((a, i) => days.map((b, j) => (i === j ? 1 : correlation(a, b)))) };
  }
  cot() { return this.once("cot", 6 * HOUR, () => this.from.fetchCot(this.d.now())); }
  surface(coin: string) { if (coin !== "BTC" && coin !== "ETH") throw new Error("Options inconnues."); return this.once(`surface ${coin}`, 10 * MIN, () => this.from.fetchSurface(coin, this.d.now())); }

  private rate(id: string): Promise<Daily> { const [, name, symbol] = RATES.find((x) => x[0] === id)!, now = this.d.now(); return this.once(`taux ${id}`, 15 * MIN, () => this.from.fetchDaily(name, symbol, now - 400 * DAY, now, 200)); }
  /** Peur, taux et dollar. Une ligne en panne est simplement absente. */
  async rates() {
    const got = await Promise.allSettled(RATES.map(([id]) => this.rate(id))), by = new Map(RATES.map(([id], i) => [id, got[i]!]));
    const rows = RATES.flatMap(([id, name, , unit, help]) => { const x = by.get(id)!; return x.status === "fulfilled" ? [{ id, name, unit, help, ...summary(x.value) }] : []; });
    if (!rows.length) throw (got[0] as PromiseRejectedResult).reason;
    const long = by.get("us10a")!, short = by.get("us3m")!;
    if (long.status === "fulfilled" && short.status === "fulfilled") { const s = new Map(short.value), gap = long.value.flatMap(([t, c]): Daily => (s.has(t) ? [[t, c - s.get(t)!]] : [])); if (gap.length > 30) rows.push({ id: "ecart", name: "Écart 10 ans moins 3 mois", unit: "%", help: "Sous zéro, une récession a souvent suivi.", ...summary(gap) }); }
    return rows;
  }
  /** Courbe des taux américains, une fois par semaine sur un an. */
  async curve() {
    const all = await Promise.all(CURVE.map(([, id]) => this.rate(id))), last = Math.min(...all.map((d) => d.at(-1)![0])), at = Array.from({ length: 53 }, (_, i) => last - (52 - i) * 7 * DAY);
    const rows = at.map((t) => all.map((d) => d.findLast((x) => x[0] <= t)?.[1])), keep = rows.map((r) => r.every((x) => x !== undefined));
    return { names: CURVE.map((x) => x[0]), at: at.filter((_, i) => keep[i]), rows: rows.filter((_, i) => keep[i]) as number[][] };
  }

  /** Vraies transactions de la dernière heure, sur Kraken : prix par minute, plus gros ordres, et volumes acheteurs et vendeurs par prix. */
  async deals(id: string) {
    if (!web.hasDeals(id)) throw new Error("Le détail des ordres n'est public que pour les cryptos.");
    const now = this.d.now(), start = now - HOUR;
    await this.once(`ordres ${id}`, 9000, async () => {
      let f = this.flows.get(id);
      // Trop d'oubli depuis la dernière lecture : on repart d'une heure en arrière.
      if (!f || (f.deals.at(-1)?.at ?? 0) < start) f = { last: `${start}000000`, from: start, deals: [] };
      for (let page = 0; page < 8; page++) { const { deals, last } = await this.from.fetchDeals(id, f.last); f.deals.push(...deals); if (last) f.last = last; if (deals.length < 1000) break; }
      f.deals = f.deals.filter((x) => x.at >= start); this.flows.set(id, f);
      return true;
    });
    return flow(this.flows.get(id)!.deals.filter((x) => x.at >= start), marketOf(id).digits, now);
  }
}

const fresh = (l: News[], now: number, days: number) => l.filter((n) => now - n.at < days * DAY && n.at <= now + HOUR);
const unique = (l: News[]) => l.filter((n, i) => l.findIndex((x) => x.title === n.title) === i);

/** Range les transactions pour l'écran : minutes, 40 plus gros ordres, et tableau de 12 colonnes de 5 minutes. */
export function flow(deals: Deal[], digits: number, now: number) {
  if (!deals.length) throw new Error("Aucune transaction reçue.");
  const minutes: { t: number; o: number; h: number; l: number; c: number }[] = [], orders: Deal[] = [];
  for (const d of deals) {
    const t = Math.floor(d.at / MIN) * MIN, m = minutes.at(-1), o = orders.at(-1);
    if (m?.t === t) { m.h = Math.max(m.h, d.price); m.l = Math.min(m.l, d.price); m.c = d.price; } else minutes.push({ t, o: d.price, h: d.price, l: d.price, c: d.price });
    // Un gros ordre est servi en plusieurs morceaux au même instant : ils comptent ensemble.
    if (o && o.buy === d.buy && d.at - o.at < 50) { o.price = (o.price * o.size + d.price * d.size) / (o.size + d.size); o.size += d.size; } else orders.push({ ...d });
  }
  const step = nice((Math.max(...minutes.map((m) => m.h)) - Math.min(...minutes.map((m) => m.l))) / 12, digits), from = Math.floor((now - 55 * MIN) / (5 * MIN)) * 5 * MIN;
  const cols = Array.from({ length: 12 }, (_, i) => ({ t: from + i * 5 * MIN, cells: new Map<number, [sold: number, bought: number]>() }));
  for (const d of deals) { const c = cols[Math.floor((d.at - from) / (5 * MIN))]; if (!c) continue; const row = Math.floor(d.price / step), x = c.cells.get(row) ?? [0, 0]; x[d.buy ? 1 : 0] += d.size * d.price; c.cells.set(row, x); }
  const total = (buy: boolean) => deals.reduce((a, d) => a + (d.buy === buy ? d.size * d.price : 0), 0);
  return { minutes, big: orders.sort((a, b) => b.size * b.price - a.size * a.price).slice(0, 40).map((d) => ({ at: d.at, price: d.price, value: d.size * d.price, buy: d.buy })), step, cols: cols.map((c) => ({ t: c.t, cells: [...c.cells].map(([row, [sold, bought]]) => ({ price: row * step, sold, bought })) })), sold: total(false), bought: total(true), from: deals[0]!.at };
}
/** Pas rond, 1, 2 ou 5 fois une puissance de 10, au moins égal à `x`. */
function nice(x: number, digits: number) { const p = 10 ** Math.floor(Math.log10(Math.max(x, 10 ** -digits))); return [1, 2, 5, 10].map((k) => k * p).find((k) => k >= x)!; }
