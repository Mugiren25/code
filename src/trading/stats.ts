/** Calculs du terminal, à partir de vrais prix. Rien ici ne sert à décider un trade. */
import { HOUR, type Candle } from "./data.ts";
import type { Daily } from "./sources.ts";

const DAY = 24 * HOUR, mean = (l: number[]) => l.reduce((a, x) => a + x, 0) / l.length;
/** Variations d'un prix au suivant, en %. */
const moves = (d: Daily) => d.slice(1).map(([, c], i) => (c / d[i]![1] - 1) * 100);

export interface Distribution { n: number; since: number; mean: number; sd: number; /** Déséquilibre : négatif = les grosses baisses sont plus fortes que les grosses hausses. */ skew: number; /** Excès de journées extrêmes : 0 pour une courbe normale. */ kurt: number; /** Journées au-delà de 2 et 3 écarts types, en %. */ beyond2: number; beyond3: number; last: number; /** Part des journées plus basses que la dernière, en %. */ rank: number; from: number; width: number; bins: number[] }
/** Répartition des journées. Les plus extrêmes sont comptées dans la première et la dernière barre. */
export function distribution(d: Daily, bars = 61): Distribution {
  const r = moves(d), n = r.length;
  if (n < 100) throw new Error("Pas assez de journées pour ce calcul.");
  const m = mean(r), sd = Math.sqrt(mean(r.map((x) => (x - m) ** 2))), z = r.map((x) => (x - m) / sd), share = (k: number) => (100 * z.filter((x) => Math.abs(x) > k).length) / n;
  const from = m - 5 * sd, width = (10 * sd) / bars, bins = new Array<number>(bars).fill(0), last = r.at(-1)!;
  for (const x of r) bins[Math.max(0, Math.min(bars - 1, Math.floor((x - from) / width)))]!++;
  return { n, since: d[0]![0], mean: m, sd, skew: mean(z.map((x) => x ** 3)), kurt: mean(z.map((x) => x ** 4)) - 3, beyond2: share(2), beyond3: share(3), last, rank: (100 * r.filter((x) => x < last).length) / n, from, width, bins };
}

/** Périodes de la carte des gains, en jours. `null` = depuis le 1er janvier. */
export const SPANS: [name: string, days: number | null][] = [["1 jour", 1], ["1 semaine", 7], ["1 mois", 30], ["3 mois", 91], ["Depuis janvier", null], ["1 an", 365]];
/** Gain sur chaque période, en %. `at` = heure du dernier prix. */
export function gains(c: Candle[], price: number, at: number): (number | null)[] {
  return SPANS.map(([, days]) => {
    const from = days === null ? Date.UTC(new Date(at).getUTCFullYear(), 0, 1) : at - days * DAY, old = c.findLast((b) => b.t + HOUR <= from);
    // Un trou de plus de 5 jours avant la date : ce prix ne serait pas le bon.
    return old && from - old.t < 5 * DAY ? (price / old.c - 1) * 100 : null;
  });
}

/** Ressemblance des mouvements de deux marchés, de −1 (opposés) à 1 (identiques), sur leurs dernières journées communes. */
export function correlation(a: Daily, b: Daily, days = 90): number | null {
  const other = new Map(b), both = a.filter(([t]) => other.has(t)).slice(-days - 1);
  if (both.length < 40) return null;
  const x = moves(both), y = moves(both.map(([t]) => [t, other.get(t)!])), mx = mean(x), my = mean(y);
  const cov = mean(x.map((v, i) => (v - mx) * (y[i]! - my))), sx = Math.sqrt(mean(x.map((v) => (v - mx) ** 2))), sy = Math.sqrt(mean(y.map((v) => (v - my) ** 2)));
  return sx && sy ? cov / (sx * sy) : null;
}

export interface Seasons { /** Gain de chaque mois, en % : le plus récent d'abord. null = mois absent ou incomplet au début. */ years: { year: number; months: (number | null)[]; total: number }[]; /** Moyenne et part de mois gagnants, sur les années complètes. */ months: { avg: number; won: number; n: number }[]; /** Du lundi au dimanche. */ days: { avg: number; won: number; n: number }[]; /** Chemin moyen d'une année et chemin de l'année en cours, en % depuis le 1er janvier, un point par semaine. */ path: number[]; now: number[]; from: number; to: number; year: number }
/** Habitudes d'un marché selon la période de l'année. `span` = années complètes utilisées au plus. */
export function seasons(d: Daily, span = 20): Seasons {
  const y = (t: number) => new Date(t).getUTCFullYear(), year = y(d.at(-1)![0]), close = new Map<string, number>();
  for (const [t, c] of d) close.set(`${y(t)}-${new Date(t).getUTCMonth()}`, c); // le dernier prix du mois reste
  const end = (yy: number, m: number) => (m < 0 ? close.get(`${yy - 1}-11`) : close.get(`${yy}-${m}`)), pct = (a: number | undefined, b: number | undefined) => (a && b ? (b / a - 1) * 100 : null);
  const all = [...new Set(d.map(([t]) => y(t)))].filter((yy) => end(yy, -1) && yy >= year - span).reverse(), full = all.filter((yy) => yy !== year);
  if (full.length < 5) throw new Error("Pas assez d'années pour ce calcul.");
  const years = all.map((yy) => { const months = Array.from({ length: 12 }, (_, m) => pct(end(yy, m - 1), end(yy, m))); return { year: yy, months, total: pct(end(yy, -1), end(yy, 11) ?? d.at(-1)![1])! }; });
  const sum = (l: number[]) => ({ avg: l.length ? mean(l) : 0, won: l.length ? (100 * l.filter((x) => x > 0).length) / l.length : 0, n: l.length });
  const byDay: number[][] = [[], [], [], [], [], [], []], used = d.filter(([t]) => y(t) >= full.at(-1)!);
  moves(used).forEach((x, i) => byDay[(new Date(used[i + 1]![0]).getUTCDay() + 6) % 7]!.push(x));
  // Chemin d'une année : prix de chaque semaine par rapport au dernier prix de l'année d'avant.
  const walk = (yy: number, weeks: number) => { const base = end(yy, -1)!, days = d.filter(([t]) => y(t) === yy); return Array.from({ length: weeks }, (_, w) => ((days.findLast(([t]) => t <= Date.UTC(yy, 0, 1) + w * 7 * DAY)?.[1] ?? base) / base - 1) * 100); };
  const paths = full.map((yy) => walk(yy, 53));
  return { years, months: Array.from({ length: 12 }, (_, m) => sum(years.filter((x) => x.year !== year).flatMap((x) => x.months[m] ?? []))), days: byDay.map(sum), path: paths[0]!.map((_, w) => mean(paths.map((p) => p[w]!))), now: walk(year, Math.floor((d.at(-1)![0] - Date.UTC(year, 0, 1)) / (7 * DAY)) + 1), from: full.at(-1)!, to: full[0]!, year };
}

/** Dernière valeur, variation sur un mois, plus bas et plus haut d'un an, et une courbe allégée. */
export function summary(d: Daily, points = 60) {
  const last = d.at(-1)!, month = d.findLast(([t]) => t <= last[0] - 30 * DAY), year = d.filter(([t]) => t >= last[0] - 365 * DAY).map((x) => x[1]), step = Math.max(1, year.length / points);
  return { value: last[1], at: last[0], day: d.length > 1 ? last[1] - d.at(-2)![1] : 0, month: month ? last[1] - month[1] : null, monthPct: month ? (last[1] / month[1] - 1) * 100 : null, low: Math.min(...year), high: Math.max(...year), line: Array.from({ length: Math.min(points, year.length) }, (_, i) => year[Math.min(year.length - 1, Math.round(i * step + step - 1))]!) };
}
