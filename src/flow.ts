/** Suit en direct les transactions d'un token et cherche des signes de manipulation. N'achète jamais rien. */
import { z } from "zod";
import { sleep } from "./http.ts";
import type { Level } from "./scan.ts";
import { parseTrades, TxSchema, type Rpc, type Tx } from "./solana.ts";

export interface Swap { signature: string; at: number; slot: number; wallet: string; side: "buy" | "sell"; amount: number; sol: number }
export interface Verdict { level: Level | "wait"; title: string; points: { level: Level; text: string }[]; wallets: { address: string; trades: number; sharePct: number; both: boolean }[] }

/** En dessous, un pourcentage ne veut rien dire. */
export const MIN_SWAPS = 20;
const KEEP = 400, FIRST = 50, PER_TICK = 12, FOLLOW_MS = 15 * 60_000;

/** Achats et ventes de ce token par les signataires : les pools et routeurs ne signent pas. */
export function parseSwaps(tx: Tx, mint: string): { swaps: Swap[]; tiny: boolean } {
  if (tx.meta.err) return { swaps: [], tiny: false };
  const swaps: Swap[] = [];
  let moved = false;
  tx.transaction.message.accountKeys.forEach((k, i) => {
    if (!k.signer && i !== 0) return;
    const held = (list: Tx["meta"]["preTokenBalances"]) => (list ?? []).filter((b) => b.owner === k.pubkey && b.mint === mint).reduce((n, b) => n + Number(b.uiTokenAmount.amount) / 10 ** b.uiTokenAmount.decimals, 0);
    const amount = Math.abs(held(tx.meta.postTokenBalances) - held(tx.meta.preTokenBalances));
    if (!amount) return;
    moved = true;
    const t = parseTrades(tx, k.pubkey).find((x) => x.mint === mint);
    if (t) swaps.push({ signature: t.signature, at: t.at, slot: tx.slot ?? 0, wallet: k.pubkey, side: t.side, amount, sol: Math.abs(tx.meta.postBalances[i]! - tx.meta.preBalances[i]!) / 1e9 });
  });
  return { swaps, tiny: moved && !swaps.length };
}

const pct = (n: number) => `${Math.round(n * 100)} %`;

export function detect(swaps: Swap[], tiny: number, creator: string | null): Verdict {
  const points: Verdict["points"] = [], add = (level: Level, text: string) => points.push({ level, text });
  const by = new Map<string, { trades: number; buy: number; sell: number }>();
  let volume = 0;
  for (const s of swaps) {
    const w = by.get(s.wallet) ?? { trades: 0, buy: 0, sell: 0 };
    w.trades++; w[s.side] += s.amount; volume += s.amount;
    by.set(s.wallet, w);
  }
  const roundTrip = (w: { buy: number; sell: number }) => Math.min(w.buy, w.sell) >= 0.5 * Math.max(w.buy, w.sell);
  const wallets = [...by].map(([address, w]) => ({ address, trades: w.trades, sharePct: volume ? ((w.buy + w.sell) / volume) * 100 : 0, both: roundTrip(w) })).sort((a, b) => b.sharePct - a.sharePct);
  const top = wallets.slice(0, 6);

  // La vente du créateur compte même avec peu de transactions.
  const out = creator ? swaps.filter((s) => s.wallet === creator && s.side === "sell").length : 0;
  if (out) add("bad", `Le créateur a vendu (${out} vente(s) vue(s))`);
  if (swaps.length < MIN_SWAPS) {
    return { level: out ? "bad" : "wait", title: out ? "SIGNES DE MANIPULATION" : "PAS ENCORE ASSEZ DE TRANSACTIONS", points: [...points, { level: "warn", text: `${swaps.length} trade(s) lu(s), il en faut ${MIN_SWAPS} pour juger` }], wallets: top };
  }

  const wash = wallets.filter((w) => w.both).reduce((n, w) => n + w.sharePct, 0) / 100;
  add(wash >= 0.5 ? "bad" : wash >= 0.25 ? "warn" : "good", `Des wallets qui achètent puis revendent à peu près autant font ${pct(wash)} du volume`);
  const first = wallets[0]!.sharePct / 100, five = wallets.slice(0, 5).reduce((n, w) => n + w.sharePct, 0) / 100;
  add(first >= 0.4 ? "bad" : first >= 0.2 || five >= 0.6 ? "warn" : "good", `Le plus gros wallet fait ${pct(first)} du volume, les 5 premiers ${pct(five)}`);
  const each = swaps.length / by.size;
  add(each >= 5 ? "bad" : each >= 2.5 ? "warn" : "good", `${by.size} wallets différents pour ${swaps.length} trades`);

  const slots = new Map<number, Set<string>>(), buys = swaps.filter((s) => s.side === "buy");
  for (const s of buys) slots.set(s.slot, (slots.get(s.slot) ?? new Set()).add(s.wallet));
  const groups = [...slots.values()].filter((g) => g.size >= 4), grouped = groups.reduce((n, g) => n + g.size, 0);
  if (groups.length) add(grouped / buys.length >= 0.3 ? "bad" : "warn", `${groups.length} fois, au moins 4 wallets ont acheté au même instant (${pct(grouped / buys.length)} des achats)`);
  else add("good", "Pas d'achats groupés au même instant");
  const dust = tiny / (tiny + swaps.length);
  if (dust >= 0.3) add("warn", `${pct(dust)} des transactions sont minuscules ou de simples transferts, souvent des robots`);

  const rank = { bad: 0, warn: 1, good: 2 };
  points.sort((a, b) => rank[a.level] - rank[b.level]);
  const level = points[0]!.level;
  return { level, title: { bad: "SIGNES DE MANIPULATION", warn: "QUELQUES SIGNES SUSPECTS", good: "RIEN DE SUSPECT VU" }[level], points, wallets: top };
}

const Signatures = z.array(z.object({ signature: z.string(), err: z.unknown() }));

export class Flow {
  private rpc: Pick<Rpc, "call">;
  private log: (t: string) => void;
  private gapMs: number;
  private token: { mint: string; name: string; creator: string | null; until: number } | null = null;
  private swaps: Swap[] = [];
  private cursor: string | undefined;
  private tiny = 0; private read = 0; private skipped = 0; private warned = false; private error: string | null = null;
  constructor(rpc: Pick<Rpc, "call">, log: (t: string) => void, gapMs = 150) { this.rpc = rpc; this.log = log; this.gapMs = gapMs; }

  /** Un seul token à la fois, pour ménager la clé RPC et laisser la priorité aux wallets suivis. */
  start(mint: string, name: string, creator: string | null) {
    if (this.token?.mint !== mint) { this.swaps = []; this.cursor = undefined; this.tiny = this.read = this.skipped = 0; this.warned = false; }
    this.error = null;
    this.token = { mint, name, creator, until: Date.now() + FOLLOW_MS };
  }
  stop() { if (this.token) this.token.until = 0; }
  resume() { if (this.token) this.token.until = Date.now() + FOLLOW_MS; }

  async tick() {
    const t = this.token;
    if (!t || Date.now() >= t.until) return;
    const current = () => this.token?.mint === t.mint && this.token.until > 0;
    try {
      const list = Signatures.parse(await this.rpc.call("getSignaturesForAddress", [t.mint, { commitment: "confirmed", limit: this.cursor ? 200 : FIRST, ...(this.cursor ? { until: this.cursor } : {}) }]));
      if (!current()) return;
      const ok = list.filter((s) => !s.err), todo = this.cursor ? ok.slice(0, PER_TICK) : ok;
      if (list[0]) this.cursor = list[0].signature;
      this.skipped += ok.length - todo.length;
      for (const s of todo.reverse()) {
        const raw = await this.rpc.call("getTransaction", [s.signature, { commitment: "confirmed", encoding: "jsonParsed", maxSupportedTransactionVersion: 1 }]).catch(() => null);
        if (!current()) return;
        const tx = TxSchema.safeParse(raw);
        if (tx.success) {
          const r = parseSwaps(tx.data, t.mint);
          this.read++; this.tiny += Number(r.tiny);
          this.swaps.push(...r.swaps);
          if (this.swaps.length > KEEP) this.swaps.splice(0, this.swaps.length - KEEP);
        } else this.skipped++;
        await sleep(this.gapMs);
      }
      this.error = null;
    } catch { if (current()) this.error = "Solana ne répond pas, je réessaie."; }
    if (!this.warned && current() && detect(this.swaps, this.tiny, t.creator).level === "bad") {
      this.warned = true;
      this.log(`Transactions de ${t.name} : signes de manipulation`);
    }
  }

  view() {
    const t = this.token;
    if (!t) return null;
    return {
      mint: t.mint, name: t.name, creator: t.creator, active: Date.now() < t.until, endsAt: t.until, error: this.error, read: this.read, skipped: this.skipped,
      ...detect(this.swaps, this.tiny, t.creator), recent: this.swaps.slice(-12).reverse(),
    };
  }
}
