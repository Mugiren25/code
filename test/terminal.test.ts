import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { citedIn } from "../src/trading/countries.ts";
import { HOUR, MARKETS, type Candle } from "../src/trading/data.ts";
import { RULES } from "../src/trading/elan.ts";
import { SLOW_MARKETS } from "../src/trading/slow.ts";
import { parseCalendar, parseCot, parseDeals, parseFigures, parseRss, parseSurface, type Daily, type Deal } from "../src/trading/sources.ts";
import { correlation, distribution, gains, seasons, summary } from "../src/trading/stats.ts";
import { flow, Terminal, type TerminalDeps } from "../src/trading/terminal.ts";

const DAY = 24 * HOUR, near = (a: number, b: number, e = 1e-9) => assert.ok(Math.abs(a - b) < e, `${a} ≠ ${b}`);

test("titres : source retirée du titre, caractères spéciaux lus, liens douteux et dates absentes ignorés", () => {
  const item = (t: string, l: string, d = "Sat, 26 Dec 2026 10:15:00 GMT") => `<item><title>${t}</title><link>${l}</link><guid isPermaLink="false">x</guid><pubDate>${d}</pubDate><source url="https://www.lemonde.fr">Le Monde.fr</source></item>`;
  const n = parseRss(`<rss><channel><title>Google Actualités</title>${item("L&apos;or &amp; le p&#233;trole &lt;b&gt;montent - Le Monde.fr", "https://news.google.com/a?oc=5")}${item("Piège", "javascript:alert(1)")}${item("Sans date", "https://a.fr", "bientôt")}${item("<![CDATA[Titre brut]]>", "https://b.fr")}</channel></rss>`);
  assert.deepEqual(n.map((x) => x.title), ["L'or & le pétrole <b>montent", "Titre brut"]);
  assert.deepEqual([n[0]!.source, n[0]!.at, n[0]!.lang], ["Le Monde.fr", Date.UTC(2026, 11, 26, 10, 15), "fr"]);
  assert.deepEqual(parseRss("<html>erreur</html>"), []); assert.equal(parseRss(item("&#99999999999;", "https://c.fr")).length, 1, "un code absurde ne casse rien");
});

test("pays cités : noms, habitants et capitales, sans les faux amis", () => {
  const codes = ["US", "CN", "RU", "UA", "CH", "IR", "KP", "KR", "FR", "NG", "NE", "CD", "IN", "ID", "GB", "GN", "ML", "TD"], cited = (t: string) => citedIn(t, codes);
  assert.deepEqual(cited("La Chine promet représailles et «chaos» si les États-Unis restreignent l'exportation de puces"), ["US", "CN"]);
  assert.deepEqual(cited("Guerre en Ukraine : Kiev frappée par des missiles russes"), ["RU", "UA"]);
  assert.deepEqual(cited("Corée du Nord : Kim et sa fille inaugurent une station de ski"), ["KP"]); assert.deepEqual(cited("La Corée du Sud exporte plus"), ["KR"]);
  assert.deepEqual(cited("L’Inde et l'Indonésie signent un accord"), ["IN", "ID"]); assert.deepEqual(cited("Pluies en RDC : 115 morts à Kinshasa"), ["CD"]);
  assert.deepEqual(cited("Au Nigeria, un mouvement de foule"), ["NG"]); assert.deepEqual(cited("La Fed remonte ses taux, Wall Street recule"), ["US"]);
  assert.deepEqual(["France 5 en direct", "Le Tour de France passe en Chine", "France Travail embauche", "La France vote son budget"].map((t) => cited(t).join()), ["", "CN", "FR", "FR"]);
  assert.deepEqual(["La BCE baisse ses taux", "L'Union européenne répond", "Inflation en zone euro", "Un vol pour Pékin"].map((t) => citedIn(t, ["EU"]).length), [1, 1, 1, 0]);
  for (const t of ["Un homme meurt sur les montagnes russes d'un parc", "Pouvoir d'achat en berne", "Selon le Washington Post, rien ne change", "Le malin génie du football", "Des coulées de boue à Bouillante"]) assert.deepEqual(cited(t), [], t);
});

test("calendrier : noms en français, dates incertaines retirées, heure inconnue signalée", () => {
  const at = Date.UTC(2027, 0, 8, 13, 30), ev = (event: string, eventTime: number, x = {}) => ({ event, eventTime, countryCode: "US", period: "Dec", prior: "4", ...x });
  const l = parseCalendar({ finance: { result: { economicEvents: [{ records: [ev("Non-Farm Payrolls", at), ev("CPI YY *", at + DAY), ev("FOMC Decision Fed Funds Tgt Rate", at - DAY)] }, { records: [ev("Unemployment Rate Adj*", Date.UTC(2027, 0, 5), { countryCode: "CH" }), ev("Unemployment Rate Adj*", Date.UTC(2027, 0, 6), { countryCode: "CH" }), ev("GDP YY Monthly*", Date.UTC(2027, 0, 9), { countryCode: "RU", actual: "0.5" }), ev("Zorglub Index", at + 2 * DAY)] }] } } });
  assert.deepEqual(l.map((x) => [x.country, x.name, x.timed]), [["US", "Décision de la Fed sur les taux", true], ["US", "Emplois créés en un mois (NFP)", true], ["RU", "Croissance (PIB), sur 1 an", false], ["US", "Inflation, sur 1 an", true], ["US", "Zorglub Index", true]]);
  assert.deepEqual([l[2]!.actual, l[1]!.actual, l[1]!.prior], ["0.5", null, "4"]); assert.deepEqual(parseCalendar({ finance: { error: "x" } }), []);
});

test("paris des gros acteurs : place dans l'historique, et rien si trop peu de rapports", () => {
  const row = (i: number, long: number, short: number, code = "088691") => ({ cftc_contract_market_code: code, report_date_as_yyyy_mm_dd: new Date(Date.UTC(2026, 0, 6) + i * 7 * DAY).toISOString(), noncomm_positions_long_all: String(long), noncomm_positions_short_all: String(short) });
  const l = parseCot([...Array.from({ length: 60 }, (_, i) => row(i, 100 + i, 100)), row(60, 130, 100), row(0, 5, 1, "097741")].reverse());
  assert.equal(l.length, 1); assert.deepEqual([l[0]!.id, l[0]!.net, l[0]!.before], ["or", 30, 59]); near(l[0]!.index, (100 * 30) / 59); near(l[0]!.longPct, (100 * 130) / 230);
});

test("surface de volatilité : options pas encore gagnantes, valeurs entre deux prix, séries trop proches ignorées", () => {
  const now = Date.UTC(2026, 11, 26), o = (d: string, k: number, side: string, iv: number) => ({ instrument_name: `BTC-${d}-${k}-${side}`, underlying_price: 100, mark_iv: iv, estimated_delivery_price: 99 });
  const serie = (d: string) => [70, 80, 90].flatMap((k) => [o(d, k, "P", 200 - k), o(d, k, "C", 1)]).concat([100, 110, 130].flatMap((k) => [o(d, k, "C", k), o(d, k, "P", 1)]));
  const s = parseSurface({ result: [...serie("26MAR27"), ...serie("29JAN27"), ...serie("25JUN27"), ...serie("28DEC26")] }, "BTC", now);
  assert.deepEqual(s.days, [34, 90, 181]); assert.equal(s.price, 99); const row = s.rows[0]!, at = (k: number) => row[s.strikes.indexOf(k)]!;
  assert.deepEqual([at(70), at(80), at(85), at(95), at(100), at(120), at(130)], [130, 120, 115, 105, 100, 120, 130]);
  assert.throws(() => parseSurface({ result: serie("26MAR27") }, "BTC", now), /pas assez/);
});

test("transactions Kraken et chiffres des pays : bien lus, et une réponse vide est une erreur", () => {
  const { deals, last } = parseDeals({ error: [], result: { XXBTZUSD: [["49322.6", "0.5", 1798283127.6276822, "s", "l", "", 1], ["0", "1", 1798283128, "b", "m", "", 2]], last: "179" } });
  assert.deepEqual(deals, [{ at: 1798283127628, price: 49322.6, size: 0.5, buy: false }]); assert.equal(last, "179"); assert.throws(() => parseDeals({ error: ["EAPI:Rate limit exceeded"] }), /Rate limit/);
  const row = (id: string, date: string, value: number | null) => ({ country: { id }, date, value });
  assert.deepEqual(parseFigures([{ page: 1 }, [row("FR", "2025", 0.804517), row("FR", "2024", 1.1), row("FR", "2026", null), row("1A", "2025", 3)]]), { FR: [[2024, 1.1], [2025, 0.80452]] }); assert.throws(() => parseFigures([{ message: "non" }]), /vide/);
});

/** Un prix par jour à partir de variations en %. */
const prices = (moves: number[], from = Date.UTC(2020, 0, 1)): Daily => { let p = 100; return [[from, p], ...moves.map((m, i): [number, number] => [from + (i + 1) * DAY, (p *= 1 + m / 100)])]; };
test("répartition des journées : moyenne, écart type et queues, vérifiés à la main", () => {
  const d = distribution(prices([...Array.from({ length: 200 }, (_, i) => (i % 2 ? 1 : -1)), 10, -0.5]));
  assert.equal(d.n, 202); near(d.mean, 9.5 / 202, 1e-6); near(d.sd, Math.sqrt((200 + 100 + 0.25) / 202 - (9.5 / 202) ** 2), 1e-6); near(d.beyond3, 100 / 202, 1e-6); near(d.last, -0.5, 1e-6); near(d.rank, (100 * 100) / 202, 1e-6);
  assert.equal(d.bins.reduce((a, x) => a + x, 0), 202); assert.equal(d.bins.at(-1), 1, "la journée extrême est dans la dernière barre"); assert.ok(d.skew > 0 && d.kurt > 0);
  assert.throws(() => distribution(prices([1, 2, 3])), /Pas assez/);
});

test("carte des gains : le prix d'avant est le bon, et un trou ne donne pas de faux chiffre", () => {
  const at = Date.UTC(2026, 5, 15, 12), c = Array.from({ length: 170 * 24 }, (_, i): Candle => ({ t: at - (170 * 24 - i) * HOUR, o: 1, h: 1, l: 1, c: 100 + i, v: 0 })), n = c.length;
  const g = gains(c, 200 + n, at);
  near(g[0]!, ((200 + n) / (100 + n - 25) - 1) * 100); near(g[1]!, ((200 + n) / (100 + n - 7 * 24 - 1) - 1) * 100); assert.equal(g[5], null, "moins d'un an de prix");
  assert.ok(g[4] !== null && Math.abs(g[4]! - ((200 + n) / c.findLast((b) => b.t + HOUR <= Date.UTC(2026, 0, 1))!.c - 1) * 100) < 1e-9);
  assert.equal(gains(c.filter((b) => b.t < at - 60 * DAY || b.t > at - 20 * DAY), 200, at)[2], null, "trou autour de la date");
});

test("corrélation : 1, −1, et rien si trop peu de journées communes", () => {
  const m = Array.from({ length: 95 }, (_, i) => Math.sin(i * 1.7)), a = prices(m), b = prices(m.map((x) => 2 * x)), c = prices(m.map((x) => -x));
  near(correlation(a, b)!, 1, 1e-9); near(correlation(a, c)!, -1, 1e-9); assert.equal(correlation(a, b.slice(0, 20)), null); assert.equal(correlation(a, a.map(([t]) => [t, 5])), null, "un prix qui ne bouge pas");
});

test("saisons : chaque mois et chaque jour au bon endroit, l'année en cours à part", () => {
  // Le prix gagne 1 % le 1er de chaque mois de mars, et 0 sinon. Fin le 15 juin 2026.
  const d: Daily = []; let p = 100;
  for (let t = Date.UTC(2017, 11, 1); t <= Date.UTC(2026, 5, 15); t += DAY) { const x = new Date(t); if (x.getUTCMonth() === 2 && x.getUTCDate() === 1) p *= 1.01; d.push([t, p]); }
  const s = seasons(d);
  assert.deepEqual([s.from, s.to, s.year, s.years.length], [2018, 2025, 2026, 9]); near(s.months[2]!.avg, 1); assert.equal(s.months[2]!.won, 100); near(s.months[3]!.avg, 0); assert.equal(s.months[0]!.n, 8);
  assert.equal(s.years[0]!.year, 2026); near(s.years[0]!.total, 1); assert.equal(s.years[0]!.months[8], null); near(s.path[4]!, 0); near(s.path[52]!, 1, 1e-6); assert.equal(s.now.length, 24); near(s.now.at(-1)!, 1, 1e-6);
  near(s.days.reduce((a, x) => a + x.avg * x.n, 0), 8 + 1, 1e-6); assert.equal(s.days.length, 7);
  assert.throws(() => seasons(d.filter(([t]) => t > Date.UTC(2023, 0, 1))), /Pas assez/);
});

test("résumé : variation sur un mois, plus bas et plus haut d'un an", () => {
  const s = summary(Array.from({ length: 500 }, (_, i): [number, number] => [i * DAY, i]));
  assert.deepEqual([s.value, s.month, s.low, s.high, s.line.length, s.line.at(-1)], [499, 30, 134, 499, 60, 499]);
});

/** Terminal avec de fausses sources. `clock.now` avance à la main. */
const START = Date.UTC(2026, 11, 26, 12);
function terminal(sources: Record<string, (...a: never[]) => unknown>, path = join(mkdtempSync(join(tmpdir(), "terminal-")), "pays.json")) {
  const clock = { now: START }, logs: string[] = [];
  return { t: new Terminal({ now: () => clock.now, log: (x) => logs.push(x), path, book: new Map(), quotes: new Map(), sources: sources as TerminalDeps["sources"] }), clock, logs, path };
}

test("sources : lues une seule fois, et en panne la dernière valeur reste, mais jamais trop vieille", async () => {
  let calls = 0, down = false;
  const { t, clock, logs } = terminal({ fetchCot: async () => { calls++; if (down) throw new Error("CFTC : injoignable"); return calls; } });
  assert.deepEqual(await Promise.all([t.cot(), t.cot()]), [1, 1]);
  clock.now += 5 * HOUR; await t.cot(); assert.equal(calls, 1, "gardée 6 heures");
  clock.now += 2 * HOUR; down = true;
  assert.equal(await t.cot(), 1); assert.equal(calls, 2); assert.match(logs.join(), /injoignable/);
  clock.now += 30_000; assert.equal(await t.cot(), 1); assert.equal(calls, 2, "pas de nouvel essai avant une minute");
  clock.now += 31_000; assert.equal(await t.cot(), 1); assert.equal(calls, 3);
  clock.now += 18 * HOUR; await assert.rejects(t.cot(), /injoignable/, "au-delà d'un jour, le panneau dit qu'il est en panne");
  down = false; assert.equal(await t.cot(), 5);
});

test("bande rouge : une source sur deux suffit, sans doublon, sans vieux titre ni page de cotation", async () => {
  const n = (title: string, hours: number) => ({ title, source: "Presse", link: "https://a.fr", at: START - hours * HOUR, lang: "fr" });
  const world = [n("Sommet à Genève", 2), n("Vieux titre", 40), n("Dollar en baisse", 5)], markets = [n("Dollar en baisse", 5), n("Bitcoin : le cours en direct", 1), n("La Fed garde ses taux", 1), n("Recette de Noël", 1)];
  const titles = async (a: boolean, b: boolean) => (await terminal({ fetchWorld: async () => { if (!a) throw new Error("monde coupé"); return world; }, fetchSearch: async () => { if (!b) throw new Error("marchés coupés"); return markets; } }).t.headlines()).map((x) => x.title);
  assert.deepEqual(await titles(true, true), ["La Fed garde ses taux", "Sommet à Genève", "Dollar en baisse"]);
  assert.deepEqual(await titles(true, false), ["Sommet à Genève", "Dollar en baisse"]);
  assert.deepEqual(await titles(false, true), ["La Fed garde ses taux", "Dollar en baisse"]);
  await assert.rejects(titles(false, false), /monde coupé/);
});

test("globe : pays comptés une fois par titre, et reliés quand un titre les cite ensemble", async () => {
  const n = (title: string) => ({ title, source: "Presse", link: "https://a.fr", at: START - HOUR, lang: "fr" });
  const g = await terminal({ fetchWorld: async () => [n("La Chine et le Japon signent, la Chine se réjouit"), n("Pékin répond à Tokyo"), n("Séisme au Japon"), n("Sans pays")] }).t.globe(["CN", "JP", "FR"]);
  assert.deepEqual(g.cited.map((x) => [x.code, x.name, x.n]), [["JP", "Japon", 3], ["CN", "Chine", 2]]);
  assert.deepEqual(g.links.map((x) => [[x.a, x.b].sort().join(), x.n]), [["CN,JP", 2]]);
  assert.deepEqual(g.news.map((x) => x.countries.length), [2, 2, 1, 0]);
});

test("chiffres des pays : gardés 14 jours sur le disque, et relus si le fichier est abîmé", async () => {
  let calls = 0; const sources = { fetchFigures: async () => ({ FR: { inflation: [[2025, ++calls]] } }) }, a = terminal(sources);
  await a.t.figures(); assert.equal(JSON.parse(readFileSync(a.path, "utf8")).at, START);
  const b = terminal(sources, a.path); assert.deepEqual(await b.t.figures(), { FR: { inflation: [[2025, 1]] } }); assert.equal(calls, 1, "le bot relancé ne redemande rien");
  const c = terminal(sources, a.path); c.clock.now += 15 * DAY; await c.t.figures(); assert.equal(calls, 2);
  writeFileSync(a.path, "{"); await terminal(sources, a.path).t.figures(); assert.equal(calls, 3);
});

test("gros ordres : toutes les pages sont lues, seule la dernière heure compte, et rien d'inconnu n'est demandé", async () => {
  const asked: string[] = [], deal = (min: number, buy = true): Deal => ({ at: START - min * 60_000, price: 100, size: 1, buy });
  let pages: Deal[][] = [Array.from({ length: 1000 }, () => deal(70)), [deal(30), deal(10, false)]];
  const { t, clock } = terminal({ fetchDeals: async (_: never, since: never) => { asked.push(since); return { deals: pages.shift() ?? [], last: `suite${asked.length}` }; } });
  const f = await t.deals("btc");
  assert.deepEqual(asked, [`${START - HOUR}000000`, "suite1"]); assert.deepEqual([f.bought, f.sold, f.big.length], [100, 100, 2]);
  clock.now += 10_000; pages = [[deal(-0.1)]]; assert.equal((await t.deals("btc")).bought, 200, "la suite s'ajoute"); assert.equal(asked.at(-1), "suite2");
  clock.now += 3 * HOUR; pages = [[]]; await assert.rejects(t.deals("btc"), /Aucune transaction/); assert.equal(asked.at(-1), `${clock.now - HOUR}000000`, "après une longue coupure, on repart d'une heure en arrière");
  await assert.rejects(t.deals("or"), /cryptos/); await assert.rejects(t.country("fr'"), /Pays inconnu/); await assert.rejects(t.distribution("lune"), /Marché inconnu/); assert.throws(() => t.surface("DOGE"), /inconnues/);
});

test("gros ordres : morceaux d'un même ordre réunis, sommes et tableau justes", () => {
  const t0 = START - 60_000, d = (ms: number, price: number, size: number, buy: boolean): Deal => ({ at: t0 + ms, price, size, buy });
  const f = flow([d(0, 100, 1, true), d(20, 102, 3, true), d(30, 101, 1, false), d(5000, 100, 2, true)], 1, START);
  assert.deepEqual(f.big.map((x) => [Math.round(x.value), x.buy]), [[406, true], [200, true], [101, false]]); near(f.big[0]!.price, 101.5);
  assert.deepEqual([f.bought, f.sold], [606, 101]); assert.deepEqual(f.minutes, [{ t: t0, o: 100, h: 102, l: 100, c: 100 }]);
  assert.equal(f.cols.length, 12); near(f.cols.flatMap((c) => c.cells).reduce((a, c) => a + c.bought + c.sold, 0), 707);
  assert.throws(() => flow([], 1, START), /Aucune transaction/);
});

// Les fichiers de la page sont du JavaScript simple : `any` ici.
const page = (file: string): Promise<any> => import(`../src/trading/page/${file}.js`);

test("page : nombres à la française, vrai signe moins, jamais de « −0 »", async () => {
  const { num, signed, eur, pct, esc, lasts, ago } = await page("base"), plain = (s: string) => s.replace(/[\u202f\u00a0]/g, " ");
  assert.deepEqual([num(1234.5), num(-1234.5), num(-0.001), num(-0), num(0.4, 0)].map(plain), ["1 234,50", "−1 234,50", "0,00", "0,00", "0"]);
  assert.deepEqual([signed(1, 1, " %"), signed(-1, 1, " %"), signed(0.001), eur(-12.3), eur(12.3), eur(12.3, false), pct(-1)].map(plain), ["+1,0 %", "−1,0 %", "0,00", "−12,30 €", "+12,30 €", "12,30 €", "−100 %"]);
  assert.equal(esc(`<b a="1">&'`), "&#60;b a=&#34;1&#34;&#62;&#38;&#39;"); assert.deepEqual([lasts(45), lasts(185), lasts(3120)], ["45 min", "3 h 05", "2 j 4 h"]);
  assert.deepEqual([ago(START, START + 20_000), ago(START, START + HOUR), ago(START, START + 3 * DAY)], ["à l'instant", "il y a 1 h", "il y a 3 j"]);
});

test("page : prix moyen pondéré, trous et graduations", async () => {
  const { vwap, gaps, ticks, exact } = await page("graphe"), c = (t: number, o: number, h: number, l: number, cl: number, v = 1): Candle => ({ t, o, h, l, c: cl, v });
  const d = Date.UTC(2026, 11, 1, 20), l = [c(d, 10, 12, 8, 10, 1), c(d + HOUR, 10, 14, 10, 12, 3), c(d + 2 * HOUR, 20, 22, 18, 20, 5)];
  assert.deepEqual(vwap(l), [10, 11.5, 20], "remis à zéro à 22 h UTC"); assert.equal(vwap(l.map((x) => ({ ...x, v: 0 }))), null);
  // Vendredi à 100, dimanche à 110 : le trou se referme en partie jusqu'à 104, puis en entier.
  const w = [c(0, 100, 101, 99, 100), c(50 * HOUR, 110, 111, 109, 110), c(51 * HOUR, 110, 110, 104, 105)];
  assert.deepEqual(gaps(w, HOUR).map((g: { from: number; to: number }) => [g.from, g.to]), [[100, 104]]);
  assert.equal(gaps([...w, c(52 * HOUR, 105, 105, 99, 100)], HOUR).length, 0); assert.equal(gaps(w.map((x, i) => ({ ...x, t: i * HOUR })), HOUR).length, 0, "sans fermeture, pas de trou");
  assert.deepEqual(ticks(0, 10, 5), [0, 2, 4, 6, 8, 10]); assert.deepEqual(ticks(1, 1, 5), []);
  // Un axe n'arrondit jamais ses graduations : 2,5 % ne devient pas « 3 % ».
  assert.deepEqual([ticks(-5, 5, 4), ticks(0, 0.07, 4), ticks(0, 9, 5)].map(exact), [1, 2, 0]);
  // Sur un prix, pas de pas plus fin que ce que le marché affiche.
  assert.deepEqual(ticks(100, 101, 4), [100, 100.25, 100.5, 100.75, 101]); assert.deepEqual(ticks(100, 101, 4, 0.1), [100, 100.5, 101]); assert.deepEqual(ticks(100, 100.2, 5, 0.1).map((x: number) => x.toFixed(1)), ["100.0", "100.1", "100.2"]);
});

test("page : bougies d'élan, avec le niveau dépassé tracé sur les 20 bougies d'avant", async () => {
  const { bursts } = await page("graphe"), n = 30, fill = <T>(x: T) => Array.from({ length: n }, () => x), sign = fill(0), miss = fill<string | null>(null), high = fill<number | null>(110), low = fill<number | null>(90);
  sign[5] = 1; miss[5] = "volume trop faible"; sign[25] = -1; miss[25] = ""; high[25] = 120; low[25] = 80;
  assert.deepEqual(bursts({ high, low, sign, miss }), [{ i: 5, dir: 1, from: 0, level: 110, full: false, miss: "volume trop faible" }, { i: 25, dir: -1, from: 5, level: 80, full: true, miss: "" }]);
  assert.deepEqual(bursts(undefined), []); assert.deepEqual(bursts({ high: [null], low: [null], sign: [1], miss: [""] }), [], "sans les 20 bougies d'avant, rien à tracer");
});

test("page : meilleur prix d'un trade, sans jamais montrer la suite pendant une relecture", async () => {
  const { reach } = await page("graphe"), t = { dir: 1, entry: 100, stop: 90, best: 3 }, s = { dir: -1, entry: 100, stop: 110, best: 2.5 }, bar = (h: number, l: number) => ({ h, l });
  assert.deepEqual([reach(t), reach(s), reach({ ...t, best: 0 })], [130, 75, 100]);
  assert.deepEqual([reach(t, [bar(104, 99), bar(112, 101)]), reach(t, [bar(150, 99)]), reach(t, [bar(99, 95)]), reach(t, []), reach(s, [bar(101, 88)])], [112, 130, 100, 100, 88]);
});

test("page : barres couchées autour de zéro et anneau", async () => {
  const { rows, ring } = await page("courbes"), sizes = (svg: string) => [...svg.matchAll(/<rect class="b [pm]" x="([\d.]+)" [^>]*?width="([\d.]+)"/g)].map((m) => [Number(m[1]), Number(m[2])] as [number, number]);
  const svg = rows({ w: 400, label: "Par année", items: [{ name: "2021", v: 100 }, { name: "2022", v: -50, text: "−50 fois" }, { name: "2023", v: 0 }] }), [a, b] = sizes(svg) as [[number, number], [number, number]];
  assert.equal(sizes(svg).length, 2, "zéro n'a pas de barre"); assert.ok(Math.abs(a[0] - (b[0] + b[1])) < 0.2, "les deux partent du même trait"); assert.ok(Math.abs(a[1] - 2 * b[1]) < 0.3, "deux fois plus long pour deux fois plus");
  assert.match(svg, />−50 fois</); assert.match(svg, /role="img" aria-label="Par année"/); assert.doesNotMatch(svg + rows({ w: 300, label: "", items: [{ name: "x", v: 0 }] }) + rows({ w: 300, label: "", items: [] }) + ring({ part: 0, label: "" }) + ring({ part: 1, label: "" }), /NaN|Infinity|undefined/);
  const arc = (part: number) => (/stroke-dasharray="([\d.]+) ([\d.]+)"/.exec(ring({ part, label: "" })) ?? []).slice(1).map(Number); const [on, all] = arc(0.25) as [number, number]; assert.ok(Math.abs(on / all - 0.25) < 0.002); assert.equal(arc(0)[0], 0);
});

test("page : ce que chaque bot attend, et « environ 1 sur 4 »", async () => {
  const { waits, oneIn } = await page("rapide"), lane = { buy: 102, sell: 95 };
  assert.deepEqual(waits(lane, 100).map((x: { dir: number; level: number; gap: number }) => [x.dir, x.level, Number(x.gap.toFixed(3))]), [[1, 102, 2], [-1, 95, 5]]);
  assert.deepEqual(waits({ buy: 110, sell: 99 }, 100).map((x: { dir: number }) => x.dir), [-1, 1], "le plus proche d'abord"); assert.equal(waits({ buy: 98, sell: null }, 100)[0].gap, 0, "déjà au-dessus : il ne reste qu'à finir là");
  assert.deepEqual([waits({ buy: null, sell: null }, 100), waits(lane, null)], [[], []]);
  assert.deepEqual([oneIn(23, 93), oneIn(122, 381), oneIn(0, 12), oneIn(0, 0), oneIn(9, 10)], ["environ 1 sur 4", "environ 1 sur 3", "aucun", "aucun trade", "9 sur 10"]);
});

test("page : un marché qu'aucun bot ne suit le dit, au lieu de rester sur « chargement »", async () => {
  const { where, absent } = await page("comptes"), { stand, past } = await page("rapide"), rules = [{ id: "4h", name: "Bot 4 h", markets: ["or"] }, { id: "1h", name: "Bot 1 h", markets: ["or", "eurusd"] }];
  const S = { rules, lanes: [{ bot: "4h", market: "or", buy: 102, sell: null, trade: null }], open: [] as object[] }, say = (id: string, price: number | null, s = S) => where(stand({ id, price }, s), false);
  assert.deepEqual([say("or", 100), say("or", 103), say("eurusd", 1), say("gbpusd", 1), say("gbpusd", null)], ["achat à +2,0 %", "achat possible", "chargement", "voir compte lent", "voir compte lent"]);
  assert.equal(where(stand({ id: "gbpusd", price: 1, problem: "en panne" }, S), false), "prix indisponible");
  // Marché retiré d'un bot alors qu'un trade y est encore ouvert.
  assert.equal(say("gbpusd", 1, { ...S, lanes: [{ bot: "4h", market: "gbpusd", buy: 1.4, sell: null, trade: "x" as never }], open: [{ id: "x", dir: 1 }] }), "acheté (4 h)");
  const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim(), lane = (market: string, n: number) => ({ market, exam: n ? { n, r: 12.34 } : null });
  assert.deepEqual([past(lane("or", 13), rules[0]), past(lane("or", 0), rules[0]), past(lane("gbpusd", 0), rules[0])].map(text), ["+12,3 fois la mise 13 trades en 2 ans", "aucun trade", "marché retiré dernier trade ici"]);
  assert.deepEqual([absent("4h", "or", rules), absent("4h", "eurusd", rules), absent("1h", "gbpusd", rules), absent("15m", "or", rules)], ["", "Le bot 4 h ne suit pas ce marché. ", "Le bot 1 h ne suit pas ce marché. ", "Les bots travaillent en 4 h et en 1 h. "]);
  assert.deepEqual(MARKETS.filter((m) => !RULES.some((r) => r.markets.includes(m.id)) && !SLOW_MARKETS.some((x) => x.id === m.id)), [], "un marché sans bot rapide est bien suivi par le compte lent");
});

test("page : niveaux d'hier, de la semaine dernière et pivots", async () => {
  const { dayLevels } = await page("graphiques"), at = (day: number) => Date.UTC(2026, 11, day - 1, 22), c = (day: number, o: number, h: number, l: number, cl: number): Candle => ({ t: at(day), o, h, l, c: cl, v: 0 });
  // Semaine du 14 décembre, puis lundi 21, mardi 22 et mercredi 23 en cours.
  const days = [c(11, 1, 99, 1, 50), c(14, 50, 60, 40, 55), c(18, 55, 70, 45, 65), c(21, 65, 80, 60, 75), c(22, 75, 90, 72, 84), c(23, 84, 85, 83, 84)];
  const get = (what: string) => Object.fromEntries(dayLevels(days, new Set([what])).map((x: { text: string; p: number }) => [x.text, x.p]));
  assert.deepEqual(get("niveaux"), { "Haut d'hier": 90, "Bas d'hier": 72, Ouverture: 84, "Haut semaine dernière": 70, "Bas semaine dernière": 40 });
  assert.deepEqual(get("pivots"), { R3: 110, R2: 100, R1: 92, P: 82, S1: 74, S2: 64, S3: 56 }); assert.deepEqual(dayLevels(days.slice(0, 1), new Set(["niveaux"])), []);
});

test("page : le résumé d'un pays ne dit que ce que disent ses chiffres", async () => {
  const { tell } = await page("ecrans"), years = (v: number[]) => v.map((x, i) => [2026 - v.length + i, x]);
  const text = tell({ croissance: years([1, 1, 1, 1, 1, 3]), inflation: years([5]), chomage: years([7.5]), echanges: years([-2]) }, "France");
  assert.match(text, /En 2025, l'économie \(France\) a grandi de 3,0 %, plus que sa moyenne/); assert.match(text, /monté de 5,0 % en 2025, au-dessus des 2 %/); assert.match(text, /7,5 % des personnes/); assert.match(text, /dépensé plus qu'il n'a gagné : −2,0 %/);
  assert.equal(tell({}, "France"), ""); assert.match(tell({ croissance: years([-1.2]) }, "France"), /a reculé de 1,2 %\.$/); assert.match(tell({ inflation: years([-0.4]) }, "France"), /baissé de 0,4 %/);
});
