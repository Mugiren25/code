import { z } from "zod";
import { fetchJson, HttpError, RateLimiter, sleep } from "./http.ts";
import type { State, WalletTrade } from "./types.ts";

export const WSOL = "So11111111111111111111111111111111111111112";
const STABLES = new Set(["EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"]);
/** En dessous, le mouvement vient des frais ou du loyer de compte, pas d'un trade. */
const MIN_SOL = 0.005;
const MIN_USD = 1;

const TokenBalance = z.object({
  accountIndex: z.number(), mint: z.string(), owner: z.string().optional(),
  uiTokenAmount: z.object({ amount: z.string(), decimals: z.number() }),
});
export const TxSchema = z.object({
  slot: z.number().optional(),
  blockTime: z.number().nullable().optional(),
  meta: z.object({
    err: z.unknown(), fee: z.number(),
    preBalances: z.array(z.number()), postBalances: z.array(z.number()),
    preTokenBalances: z.array(TokenBalance).nullable().optional(),
    postTokenBalances: z.array(TokenBalance).nullable().optional(),
  }),
  transaction: z.object({
    signatures: z.array(z.string()).min(1),
    message: z.object({ accountKeys: z.array(z.object({ pubkey: z.string(), signer: z.boolean().optional() })) }),
  }),
});
export type Tx = z.infer<typeof TxSchema>;

/** Compare les soldes avant/après : marche quel que soit le DEX. */
export function parseTrades(tx: Tx, wallet: string): WalletTrade[] {
  if (tx.meta.err) return [];
  const before = new Map<string, bigint>(), after = new Map<string, bigint>(), decimals = new Map<string, number>();
  for (const [list, into] of [[tx.meta.preTokenBalances, before], [tx.meta.postTokenBalances, after]] as const) {
    for (const b of list ?? []) {
      if (b.owner !== wallet) continue;
      into.set(b.mint, (into.get(b.mint) ?? 0n) + BigInt(b.uiTokenAmount.amount));
      decimals.set(b.mint, b.uiTokenAmount.decimals);
    }
  }
  const delta = (m: string) => (after.get(m) ?? 0n) - (before.get(m) ?? 0n);
  const ui = (m: string) => Number(delta(m)) / 10 ** (decimals.get(m) ?? 0);

  const i = tx.transaction.message.accountKeys.findIndex((k) => k.pubkey === wallet);
  let lamports = i < 0 ? 0 : tx.meta.postBalances[i]! - tx.meta.preBalances[i]!;
  if (i === 0) lamports += tx.meta.fee;
  const sol = lamports / 1e9 + ui(WSOL);
  const usd = [...STABLES].reduce((s, m) => s + ui(m), 0);
  const paid = sol < -MIN_SOL || usd < -MIN_USD;
  const received = sol > MIN_SOL || usd > MIN_USD;

  const mints = [...decimals.keys()].filter((m) => m !== WSOL && !STABLES.has(m) && delta(m) !== 0n);
  const swapped = mints.some((m) => delta(m) > 0n) && mints.some((m) => delta(m) < 0n);
  const base = { wallet, signature: tx.transaction.signatures[0]!, at: (tx.blockTime ?? Date.now() / 1000) * 1000 };
  const trades: WalletTrade[] = [];
  for (const mint of mints) {
    const d = delta(mint);
    // Un token reçu sans payer est un airdrop ; un token envoyé sans rien recevoir est un transfert.
    if (d > 0n && (paid || swapped)) trades.push({ ...base, side: "buy", mint, fraction: 1 });
    if (d < 0n && (received || swapped)) trades.push({ ...base, side: "sell", mint, fraction: Number(-d) / Number(before.get(mint)!) });
  }
  return trades;
}

/** Le RPC a répondu, mais refuse cette requête précise. */
export class RpcError extends Error {}

const BUSY = /overloaded|try again|too many requests|rate limit/i;

/** Réponse de Helius quand les crédits du mois sont finis. Un simple excès de vitesse ne dit pas ça. */
const QUOTA = /max usage reached|credits? (?:exhausted|exceeded)|out of credits/i;
/** Sans aucune réponse pendant ce temps, on prévient. */
const DOWN_MS = 5 * 60_000;
/** Crédits finis : inutile d'insister, on vérifie de temps en temps s'ils sont revenus. */
const PROBE_MS = 30_000;
export type Health = "ok" | "quota" | "down";

export class Rpc {
  health: Health = "ok";
  /** Appelée à chaque changement, avec la durée du problème quand il est fini. */
  onHealth: (h: Health, lastedMs: number) => void = () => {};
  private failingSince = 0;
  private probeAt = 0;
  private now: () => number;
  private url: string;
  private limiter: RateLimiter;
  private retryMs: number;
  constructor(url: string, retryMs = 700, now = Date.now) {
    this.url = url; this.retryMs = retryMs; this.now = now;
    this.limiter = new RateLimiter(url.includes("api.mainnet-beta.solana.com") ? 300 : 130);
  }
  private set(h: Health) {
    if (h === this.health) return;
    this.health = h;
    this.onHealth(h, h === "ok" ? this.now() - this.failingSince : 0);
  }
  private failed(text: string) {
    this.failingSince ||= this.now();
    if (QUOTA.test(text)) { this.probeAt = this.now() + PROBE_MS; this.set("quota"); }
    else if (this.health === "ok" && this.now() - this.failingSince >= DOWN_MS) this.set("down");
  }

  async call(method: string, params: unknown[]): Promise<unknown> {
    if (this.health === "quota") {
      if (this.now() < this.probeAt) throw new Error("crédits RPC du mois épuisés");
      this.probeAt = this.now() + PROBE_MS;
    }
    try {
      const r = await this.request(method, params);
      this.set("ok"); this.failingSince = 0;
      return r;
    } catch (e) {
      if (e instanceof RpcError && !QUOTA.test(e.message) && !BUSY.test(e.message)) { this.set("ok"); this.failingSince = 0; } // il a répondu
      else this.failed(e instanceof HttpError ? e.body : (e as Error).message);
      throw e;
    }
  }
  private async request(method: string, params: unknown[]): Promise<unknown> {
    for (let attempt = 0; ; attempt++) {
      const r = await fetchJson(`RPC ${method}`, this.url, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      }, { limiter: this.limiter }) as { result?: unknown; error?: { message?: string } };
      if (!r.error) return r.result;
      const message = r.error.message ?? "erreur";
      // Surcharge passagère du fournisseur : sans nouvel essai, un achat valable serait refusé.
      if (attempt >= 4 || !BUSY.test(message)) throw new RpcError(`RPC ${method} : ${message}`);
      await sleep(this.retryMs * 2 ** attempt);
    }
  }
}

const Signatures = z.array(z.object({ signature: z.string(), err: z.unknown(), blockTime: z.number().nullable().optional(), slot: z.number().optional() }));
/** Autant de transactions à lire d'un coup, ce sont des fausses. Elles arrivent par paquets dans le même bloc ; un vrai trade y est presque toujours seul. */
const FLOOD = 20, FLOOD_READS = 5;

export class WalletWatcher {
  private rpc: Pick<Rpc, "call">;
  private maxAgeMs: number;
  private missing = new Map<string, number>();
  /** Transactions déjà lues ou écartées grâce au direct, pour ne pas les payer deux fois. */
  private done = new Set<string>();
  private retryMs: number;
  constructor(rpc: Pick<Rpc, "call">, maxAgeMs: number, retryMs = 1000) { this.rpc = rpc; this.maxAgeMs = maxAgeMs; this.retryMs = retryMs; }

  skip(wallet: string, signature: string) {
    this.done.add(`${wallet} ${signature}`);
    if (this.done.size > 50_000) for (const k of this.done) { this.done.delete(k); if (this.done.size <= 40_000) break; }
  }

  private async fetch(wallet: string, signature: string, onTrade: (t: WalletTrade) => void): Promise<boolean> {
    const raw = await this.rpc.call("getTransaction", [signature, {
      commitment: "confirmed", encoding: "jsonParsed", maxSupportedTransactionVersion: 1,
    }]).catch((e) => { if (e instanceof RpcError) return null; throw e; });
    if (raw === null) return false;
    const tx = TxSchema.safeParse(raw);
    if (tx.success) parseTrades(tx.data, wallet).forEach(onTrade);
    else console.warn(`Transaction ignorée, format inconnu : ${signature}`);
    return true;
  }

  /** Lit une transaction annoncée en direct : une seule demande, sans relire la liste du wallet. */
  async read(wallet: string, signature: string, onTrade: (t: WalletTrade) => void) {
    const key = `${wallet} ${signature}`;
    if (this.done.has(key)) return;
    this.skip(wallet, signature);
    try {
      for (let i = 0; i < 5; i++) {
        if (await this.fetch(wallet, signature, onTrade)) return;
        await sleep(this.retryMs); // annoncée, mais pas encore visible
      }
    } catch (e) { this.done.delete(key); throw e; }
    this.done.delete(key); // la lecture de contrôle réessaiera
  }

  /** Lecture de contrôle : traite les nouvelles transactions, de la plus ancienne à la plus récente. */
  async poll(wallet: string, cursors: State["cursors"], onTrade: (t: WalletTrade) => void) {
    const until = cursors[wallet];
    const sigs = Signatures.parse(await this.rpc.call("getSignaturesForAddress", [
      wallet, { commitment: "confirmed", ...(until ? { until } : { limit: 1 }) },
    ]));
    if (!until) { // premier passage : on part de maintenant, sans rejouer l'historique
      if (sigs[0]) cursors[wallet] = sigs[0].signature;
      return;
    }
    const tooOld = (s: typeof sigs[number]) => s.blockTime != null && Date.now() - s.blockTime * 1000 > this.maxAgeMs;
    const wanted = (s: typeof sigs[number]) => !s.err && !tooOld(s) && !this.done.has(`${wallet} ${s.signature}`);
    const fresh = sigs.filter(wanted);
    if (fresh.length > FLOOD) { // chaque lecture coûte un crédit : on ne garde que les plus récentes de celles qui peuvent être un trade
      const block = new Map<number | undefined, number>();
      for (const s of sigs) block.set(s.slot, (block.get(s.slot) ?? 0) + 1);
      const keep = new Set(fresh.filter((s) => block.get(s.slot) === 1).slice(0, FLOOD_READS));
      for (const s of fresh) if (!keep.has(s)) this.skip(wallet, s.signature);
    }
    for (const s of sigs.reverse()) {
      if (wanted(s)) {
        this.skip(wallet, s.signature);
        let ok = false;
        try { ok = await this.fetch(wallet, s.signature, onTrade); } finally { if (!ok) this.done.delete(`${wallet} ${s.signature}`); }
        if (!ok) { // absente ou refusée : on réessaie, mais pas indéfiniment
          const tries = (this.missing.get(s.signature) ?? 0) + 1;
          this.missing.set(s.signature, tries);
          if (tries < 5) return;
          console.warn(`Transaction ignorée, illisible après 5 essais : ${s.signature}`);
        }
        this.missing.delete(s.signature);
      }
      cursors[wallet] = s.signature;
    }
  }
}
