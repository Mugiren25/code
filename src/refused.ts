/** Suit le prix des tokens refusés après 1 h et 24 h, pour savoir si les filtres évitent des pertes ou ratent des gains. */
import { existsSync, readFileSync, renameSync } from "node:fs";
import { z } from "zod";
import { fetchJson } from "./http.ts";
import { dexLimiter } from "./market.ts";
import { writeSafe } from "./store.ts";

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
export const FILTERS = { price: "Prix déjà trop haut", safety: "Sécurité du token", rug: "RugCheck", copies: "Copies et créateur", narrative: "Narrative", resale: "Revente trop chère" } as const;
export type Filter = keyof typeof FILTERS;
/** À partir de là, le refus a évité une perte ou raté un gain. Entre les deux, il n'a rien changé. */
const DOWN = -30, UP = 50;
/** Sous cette liquidité, le prix affiché ne veut plus rien dire : le token est invendable. */
const DEAD_LIQUIDITY = 1000;
/** Le prix de départ doit être celui du refus, pas d'une demi-heure après. */
const START_WITHIN = 3 * MIN;
const STEPS = [{ key: "h1", after: HOUR, until: 1.5 * HOUR }, { key: "h24", after: DAY, until: 30 * HOUR }] as const;
const KEEP_MS = 30 * DAY, KEEP = 3000, BATCH = 30, RETRY_MS = 10 * MIN;

// h1 et h24 : variation en %. null = prix introuvable ou bot éteint à ce moment-là. Absent = pas encore l'heure.
const Item = z.object({
  mint: z.string(), name: z.string(), at: z.number(), filters: z.array(z.string()),
  price: z.number().optional(), h1: z.number().nullable().optional(), h24: z.number().nullable().optional(),
});
export type Refusal = z.infer<typeof Item>;
export interface Quote { price: number; liquidity: number | null }
export type Quotes = (mints: string[]) => Promise<Map<string, Quote>>;

const Pairs = z.array(z.object({
  baseToken: z.object({ address: z.string() }), priceUsd: z.coerce.number().nullable().optional(),
  liquidity: z.object({ usd: z.number().nullable().optional() }).nullable().optional(),
}));
export function parseQuotes(raw: unknown, mints: string[]): Map<string, Quote> {
  const out = new Map<string, Quote>(), pairs = Pairs.parse(raw);
  for (const mint of mints) {
    const same = (a: string) => a === mint || (mint.startsWith("0x") && a.toLowerCase() === mint.toLowerCase());
    const p = pairs.filter((x) => same(x.baseToken.address) && x.priceUsd).sort((a, b) => (b.liquidity?.usd ?? -1) - (a.liquidity?.usd ?? -1))[0];
    if (p) out.set(mint, { price: p.priceUsd!, liquidity: p.liquidity?.usd ?? null });
  }
  return out;
}
export const dexQuotes = (dex: string): Quotes => async (mints) =>
  parseQuotes(await fetchJson("DexScreener", `https://api.dexscreener.com/tokens/v1/${dex}/${mints.join(",")}`, {}, { limiter: dexLimiter }), mints);

export interface Count { checked: number; down: number; up: number }
const count = (l: number[]): Count => ({ checked: l.length, down: l.filter((x) => x <= DOWN).length, up: l.filter((x) => x >= UP).length });
const dead = (q: Quote) => q.liquidity !== null && q.liquidity < DEAD_LIQUIDITY;

export class Refused {
  private path: string;
  private quotes: Quotes;
  private log: (t: string) => void;
  private retryAt = new Map<string, number>();
  list: Refusal[] = [];

  constructor(path: string, quotes: Quotes, log: (t: string) => void) {
    this.path = path; this.quotes = quotes; this.log = log;
    if (!existsSync(path)) return;
    try { this.list = z.array(Item).parse(JSON.parse(readFileSync(path, "utf8"))); }
    catch { // fichier abîmé : mis de côté, jamais écrasé
      try { renameSync(path, `${path}.abime-${Date.now()}`); } catch { /* il sera remplacé */ }
      log("Suivi des refus illisible : il a été mis de côté, un nouveau commence.");
    }
  }

  /** À appeler pour chaque ligne du journal. */
  note(e: { type?: string; at?: number; mint?: string; name?: string; filters?: string[] }) {
    if (!e.mint || !e.at) return;
    const open = this.list.find((x) => x.mint === e.mint && x.h24 === undefined);
    // Acheté finalement : ce n'est plus un refus.
    if (e.type === "buy" && open) { this.list = this.list.filter((x) => x !== open); this.save(); }
    // Sans filtre, c'est une panne ou un achat raté, pas un avis sur le token. Un token refusé dix fois compte une fois.
    if (e.type !== "reject" || !e.filters?.length || open) return;
    this.list.push({ mint: e.mint, name: e.name ?? e.mint, at: e.at, filters: e.filters });
    this.save();
  }

  async tick(now = Date.now()): Promise<void> {
    const before = JSON.stringify(this.list);
    this.list = this.list.filter((x) => (x.price !== undefined || now - x.at <= START_WITHIN) && now - x.at < KEEP_MS).slice(-KEEP);
    // Le bot était éteint à l'heure prévue : un prix pris trop tard fausserait le résultat.
    for (const x of this.list) for (const s of STEPS) if (x[s.key] === undefined && now - x.at > s.until) x[s.key] = null;
    const step = (x: Refusal) => STEPS.find((s) => x[s.key] === undefined && now - x.at >= s.after);
    const due = this.list.filter((x) => (this.retryAt.get(x.mint) ?? 0) <= now && (x.price === undefined || step(x))).sort((a, b) => Number(a.price !== undefined) - Number(b.price !== undefined)).slice(0, BATCH);
    if (due.length) {
      const got = await this.quotes([...new Set(due.map((x) => x.mint))]).catch(() => null); // réseau en panne : on réessaie au prochain passage
      for (const x of got ? due : []) {
        const q = got!.get(x.mint), s = step(x);
        if (x.price === undefined) {
          if (q && dead(q)) this.list = this.list.filter((y) => y !== x); // déjà mort au moment du refus : rien à mesurer
          else if (q) x.price = q.price;
        } else if (!q) this.retryAt.set(x.mint, now + RETRY_MS);
        else if (s) { x[s.key] = dead(q) ? -100 : (q.price / x.price - 1) * 100; this.retryAt.delete(x.mint); }
      }
    }
    if (JSON.stringify(this.list) !== before) this.save();
  }

  private save() {
    try { writeSafe(this.path, JSON.stringify(this.list)); }
    catch (e) { this.log(`Suivi des refus non enregistré : ${(e as Error).message}`); }
  }

  /** Refus dont le résultat après 24 h est tombé dans cette période. */
  between(from: number, to: number): Count {
    return count(this.list.flatMap((x) => (typeof x.h24 === "number" && x.at + DAY > from && x.at + DAY <= to ? [x.h24] : [])));
  }

  view() {
    const at = (key: "h1" | "h24", l = this.list) => count(l.flatMap((x) => (typeof x[key] === "number" ? [x[key]] : [])));
    return {
      waiting: this.list.filter((x) => x.h24 === undefined).length, h1: at("h1"), h24: at("h24"),
      byFilter: Object.entries(FILTERS).map(([id, name]) => ({ name, ...at("h24", this.list.filter((x) => x.filters.includes(id))) })).filter((f) => f.checked),
    };
  }
  /** Dernier suivi connu de ce token, pour la liste des refus. */
  of(mint: string | undefined) { const x = this.list.findLast((y) => y.mint === mint); return x ? { h1: x.h1 ?? null, h24: x.h24 ?? null } : null; }
}
