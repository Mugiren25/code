/** Ethereum et Robinhood Chain : lecture des wallets, prix et sécurité. Simulation seulement, rien n'est jamais signé ici. */
import { z } from "zod";
import type { Config } from "./config.ts";
import { fetchJson, RateLimiter } from "./http.ts";
import { dexLimiter, NoRouteError } from "./market.ts";
import type { Pair, WalletTrade } from "./types.ts";

export interface EvmChain {
  id: string; name: string; unit: string; chainId: number;
  /** Noms du réseau chez DexScreener et GeckoTerminal. */
  dex: string; gecko: string;
  rpc: string; rpcEnv: string;
  weth: string;
  /** Monnaies d'échange : les recevoir ou les dépenser n'est pas un trade de memecoin. */
  quotes: string[];
  pollSeconds: number; maxBlocks: number; overlap: number;
  /** Blocs par requête. L'accès public d'Ethereum refuse une recherche par wallet sur plus d'un bloc. */
  step: number;
  start: number; position: number; dailyLoss: number; fee: number;
}

export const CHAINS: EvmChain[] = [
  {
    id: "ethereum", name: "Ethereum", unit: "ETH", chainId: 1, dex: "ethereum", gecko: "eth",
    rpc: "https://ethereum-rpc.publicnode.com", rpcEnv: "ETHEREUM_RPC_URL",
    weth: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2",
    quotes: ["0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48", "0xdac17f958d2ee523a2206206994597c13d831ec7", "0x6b175474e89094c44da98b954eedeac495271d0f"],
    pollSeconds: 8, maxBlocks: 50, overlap: 2, step: 1, start: 1, position: 0.05, dailyLoss: 0.1, fee: 0.0005,
  },
  {
    id: "robinhood", name: "Robinhood", unit: "ETH", chainId: 4663, dex: "robinhood", gecko: "robinhood",
    rpc: "https://rpc.mainnet.chain.robinhood.com", rpcEnv: "ROBINHOOD_RPC_URL",
    weth: "0x0bd7d308f8e1639fab988df18a8011f41eacad73",
    quotes: ["0x5fc5360d0400a0fd4f2af552add042d716f1d168"],
    pollSeconds: 5, maxBlocks: 5000, overlap: 50, step: 5000, start: 1, position: 0.02, dailyLoss: 0.05, fee: 0.00005,
  },
];

const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const hex = z.string().regex(/^0x[0-9a-f]*$/i);
const Reply = z.object({ result: z.unknown().optional(), error: z.object({ message: z.string().optional() }).nullable().optional() });

export class EvmRpc {
  private url: string;
  private label: string;
  private limiter = new RateLimiter(150);
  constructor(url: string, label: string) { this.url = url; this.label = label; }
  async call(method: string, params: unknown[]): Promise<unknown> {
    const r = Reply.parse(await fetchJson(this.label, this.url, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }, { limiter: this.limiter }));
    if (r.error) throw new Error(`${this.label} : ${(r.error.message ?? "erreur").slice(0, 120)}`);
    return r.result;
  }
}

const Log = z.object({ address: hex, topics: z.array(hex), data: hex, transactionHash: hex, blockNumber: hex, logIndex: hex });
type Log = z.infer<typeof Log>;
const Tx = z.object({ from: hex, to: hex.nullable(), value: hex });
const Block = z.object({ timestamp: hex });
const topic = (address: string) => "0x" + address.slice(2).toLowerCase().padStart(64, "0");
const owner = (t: string) => "0x" + t.slice(-40).toLowerCase();

/** Ce que ce wallet a acheté ou vendu dans cette transaction. `amount` est en unités brutes. */
export function readSwap(wallet: string, tx: z.infer<typeof Tx>, logs: Pick<Log, "address" | "topics" | "data">[], quotes: Set<string>) {
  const net = new Map<string, bigint>();
  for (const l of logs) {
    if (l.topics.length !== 3 || l.topics[0] !== TRANSFER || !/^0x[0-9a-f]{64}$/i.test(l.data)) continue; // 4 sujets = NFT
    const token = l.address.toLowerCase(), n = BigInt(l.data), from = owner(l.topics[1]!), to = owner(l.topics[2]!);
    if (from === to) continue;
    if (to === wallet) net.set(token, (net.get(token) ?? 0n) + n);
    if (from === wallet) net.set(token, (net.get(token) ?? 0n) - n);
  }
  const moved = [...net], got = moved.filter(([, n]) => n > 0n), gave = moved.filter(([, n]) => n < 0n);
  const own = tx.from.toLowerCase() === wallet, value = own ? BigInt(tx.value) : 0n;
  const real = (list: [string, bigint][]) => list.some(([t]) => quotes.has(t));
  // Un inconnu peut envoyer un faux token au wallet, ou faire croire qu'il en sort un.
  // S'il n'a pas lancé la transaction, il faut donc un vrai mouvement de monnaie d'échange.
  const bought = own ? value > 0n || gave.length > 0 : real(gave);
  const sold = own ? value === 0n : real(got);
  const memes = (list: [string, bigint][]) => list.filter(([t]) => !quotes.has(t));
  return [
    ...(sold ? memes(gave).filter(([t]) => tx.to?.toLowerCase() !== t) : []).map(([token, n]) => ({ side: "sell" as const, token, amount: -n })), // appeler le token lui-même = simple envoi
    ...(bought ? memes(got) : []).map(([token, n]) => ({ side: "buy" as const, token, amount: n })),
  ];
}

export class EvmWatcher {
  private rpc: Pick<EvmRpc, "call">;
  private chain: EvmChain;
  private quotes: Set<string>;
  private seen = new Set<string>();
  private missing = new Map<string, number>();
  constructor(rpc: Pick<EvmRpc, "call">, chain: EvmChain) {
    this.rpc = rpc; this.chain = chain; this.quotes = new Set([chain.weth, ...chain.quotes]);
  }

  /** Deux requêtes par morceau, pour tous les wallets à la fois. `cursors.block` avance seulement si tout a été lu. */
  async poll(wallets: string[], cursors: Record<string, string>, onTrade: (t: WalletTrade) => void): Promise<void> {
    const head = Number(hex.parse(await this.rpc.call("eth_blockNumber", [])));
    const last = Number(cursors.block ?? NaN);
    if (!Number.isFinite(last)) { cursors.block = String(head); return; } // on ne trade pas le passé
    // Les serveurs publics n'ont pas tous le dernier bloc au même moment : on relit un peu en arrière.
    const from = Math.max(last + 1 - this.chain.overlap, head - this.chain.maxBlocks + 1);
    if (!wallets.length || head < from) { cursors.block = String(Math.max(head, last)); return; }
    const list = wallets.map(topic), asks: Promise<unknown>[] = [];
    for (let b = from; b <= head; b += this.chain.step) {
      const range = { fromBlock: "0x" + b.toString(16), toBlock: "0x" + Math.min(b + this.chain.step - 1, head).toString(16) };
      asks.push(this.rpc.call("eth_getLogs", [{ ...range, topics: [TRANSFER, list] }]), this.rpc.call("eth_getLogs", [{ ...range, topics: [TRANSFER, null, list] }]));
    }
    const found = (await Promise.all(asks)).flatMap((r) => z.array(Log).parse(r));
    const byTx = new Map<string, Map<string, Log>>();
    for (const l of found) {
      if (this.seen.has(l.transactionHash)) continue;
      const logs = byTx.get(l.transactionHash) ?? new Map<string, Log>();
      byTx.set(l.transactionHash, logs.set(l.logIndex, l));
    }
    const mine = new Set(wallets), times = new Map<string, number>();
    const order = [...byTx].sort((a, b) => { const x = [...a[1].values()][0]!, y = [...b[1].values()][0]!; return Number(x.blockNumber) - Number(y.blockNumber) || Number(x.logIndex) - Number(y.logIndex); });
    for (const [hash, all] of order) {
      const logs = [...all.values()], raw = await this.rpc.call("eth_getTransactionByHash", [hash]);
      if (raw === null || raw === undefined) {
        const n = (this.missing.get(hash) ?? 0) + 1;
        this.missing.set(hash, n);
        if (n < 5) throw new Error(`${this.chain.name} : transaction pas encore lisible`);
      }
      const tx = Tx.safeParse(raw);
      if (tx.success) for (const wallet of new Set(logs.flatMap((l) => l.topics.slice(1, 3).map(owner)).filter((w) => mine.has(w)))) {
        for (const s of readSwap(wallet, tx.data, logs, this.quotes)) {
          const block = logs[0]!.blockNumber;
          if (!times.has(block)) times.set(block, Number(Block.parse(await this.rpc.call("eth_getBlockByNumber", [block, false])).timestamp) * 1000);
          onTrade({ side: s.side, wallet, mint: s.token, signature: hash, at: times.get(block)!, fraction: s.side === "buy" ? 1 : await this.fraction(wallet, s.token, s.amount) });
        }
      }
      this.missing.delete(hash);
      this.seen.add(hash);
    }
    while (this.seen.size > 5000) this.seen.delete(this.seen.values().next().value!);
    cursors.block = String(head);
  }

  private async fraction(wallet: string, token: string, sold: bigint) {
    const left = BigInt(z.string().regex(/^0x[0-9a-f]{64}/i).parse(await this.rpc.call("eth_call", [{ to: token, data: "0x70a08231" + topic(wallet).slice(2) }, "latest"])).slice(0, 66));
    return Number((sold * 10_000n) / (sold + left)) / 10_000;
  }
}

const num = z.number().nullable().optional();
const Pairs = z.array(z.object({
  pairAddress: z.string(), baseToken: z.object({ address: z.string(), name: z.string(), symbol: z.string() }), priceUsd: z.coerce.number().nullable().optional(),
  liquidity: z.object({ usd: num }).nullable().optional(), volume: z.object({ h24: num }).nullable().optional(), fdv: num, pairCreatedAt: num, priceChange: z.object({ m5: num }).nullable().optional(),
  info: z.object({ websites: z.array(z.object({ url: z.string() })).nullable().optional(), socials: z.array(z.object({ url: z.string().optional() })).nullable().optional() }).nullable().optional(),
}));

const flag = z.string().optional();
const Holder = z.object({ address: z.string(), percent: z.coerce.number(), is_contract: z.coerce.number().optional(), is_locked: z.coerce.number().optional() });
const Security = z.object({
  is_open_source: flag, is_honeypot: flag, buy_tax: flag, sell_tax: flag, cannot_sell_all: flag, cannot_buy: flag, is_mintable: flag, transfer_pausable: flag, is_blacklisted: flag,
  is_proxy: flag, owner_address: flag, trust_list: flag, honeypot_with_same_creator: flag, holder_count: flag, creator_percent: flag, creator_address: flag, selfdestruct: flag,
  hidden_owner: flag, can_take_back_ownership: flag, owner_change_balance: flag, slippage_modifiable: flag, holders: z.array(Holder).optional(),
});
export type Security = z.infer<typeof Security>;
export const MAX_TAX_PCT = 5;
export const DEAD = /^0x0{36}(0{4}|dead)$/i;

/** Part de l'offre, en %, tenue par de vrais wallets. */
export function holding(s: Security) {
  const held = (s.holders ?? []).filter((h) => !h.is_contract && !h.is_locked && !DEAD.test(h.address)).map((h) => h.percent * 100).sort((a, b) => b - a);
  return { biggest: held[0] ?? 0, top10: held.slice(0, 10).reduce((a, b) => a + b, 0) };
}

/** Rend les raisons de refus. Ce qui n'est pas connu est refusé. */
export function judgeToken(s: Security, liquidityUsd: number | null, cfg: Config["safety"]): string[] {
  const out: string[] = [];
  if (liquidityUsd === null) out.push("liquidité inconnue");
  else if (liquidityUsd < cfg.minLiquidityUsd) out.push(`liquidité trop faible ($${Math.round(liquidityUsd)})`);
  if (s.is_open_source !== "1") out.push("code du token caché");
  if (s.is_honeypot === "1" || s.cannot_sell_all === "1") out.push("revente bloquée (honeypot)");
  else if (s.is_honeypot !== "0") out.push("revente impossible à vérifier");
  for (const [k, why] of [
    ["is_mintable", "le créateur peut encore créer des tokens"], ["transfer_pausable", "le créateur peut geler les échanges"], ["is_blacklisted", "le créateur peut bloquer des wallets"],
    ["hidden_owner", "propriétaire caché"], ["can_take_back_ownership", "le créateur peut reprendre le contrôle"], ["owner_change_balance", "le créateur peut modifier les soldes"], ["slippage_modifiable", "le créateur peut changer la taxe"],
  ] as const) if (s[k] === "1") out.push(why);
  const [buy, sell] = [s.buy_tax, s.sell_tax].map((t) => (t ? Number(t) * 100 : NaN)) as [number, number];
  if (Number.isNaN(buy) || Number.isNaN(sell)) out.push("taxe inconnue");
  else if (Math.max(buy, sell) > MAX_TAX_PCT) out.push(`taxe trop forte (${Math.max(buy, sell).toFixed(0)}%)`);
  // Les contrats sont surtout les pools, les verrous et les ponts ; les wallets, eux, peuvent tout vendre d'un coup.
  const { biggest, top10 } = holding(s);
  if (!s.holders?.length) out.push("répartition de l'offre inconnue");
  else {
    if (biggest > cfg.maxSingleHolderPct) out.push(`un wallet détient ${biggest.toFixed(1)}% de l'offre`);
    if (top10 > cfg.maxTop10Pct) out.push(`les 10 premiers détiennent ${top10.toFixed(1)}% de l'offre`);
  }
  return out;
}

/** Quantités de token en milliardièmes : le vrai nombre de décimales ne sert à rien en simulation. */
const RAW = 1e9;
const POOL_FEE = 0.01;
/** Part du prix gardée après l'effet de l'ordre sur une pool x*y=k dont un côté vaut `side` dollars. */
export const impact = (side: number, usd: number) => side / (side + usd);

export class EvmMarket {
  private chain: EvmChain;
  private eth = { usd: 0, at: 0 };
  private taxes = new Map<string, { buy: number; sell: number }>();
  constructor(chain: EvmChain) { this.chain = chain; }

  private async fetchPairs(token: string) {
    return Pairs.parse(await fetchJson("DexScreener", `https://api.dexscreener.com/tokens/v1/${this.chain.dex}/${token}`, {}, { limiter: dexLimiter }))
      .filter((p) => p.baseToken.address.toLowerCase() === token.toLowerCase())
      .sort((a, b) => (b.liquidity?.usd ?? -1) - (a.liquidity?.usd ?? -1));
  }
  async getPairs(token: string): Promise<Pair[]> {
    return (await this.fetchPairs(token)).map((p) => ({
      address: p.pairAddress, name: p.baseToken.name, symbol: p.baseToken.symbol, liquidityUsd: p.liquidity?.usd ?? null, fdvUsd: p.fdv ?? null,
      volume24hUsd: p.volume?.h24 ?? null, createdAt: p.pairCreatedAt ?? null, change5m: p.priceChange?.m5 ?? null, links: [...(p.info?.websites ?? []), ...(p.info?.socials ?? [])].flatMap((l) => l.url ? [l.url] : []),
    }));
  }
  private async ethUsd() {
    if (Date.now() - this.eth.at < 60_000) return this.eth.usd;
    const usd = (await this.fetchPairs(this.chain.weth))[0]?.priceUsd;
    if (!usd) throw new Error(`prix de l'${this.chain.unit} inconnu`);
    this.eth = { usd, at: Date.now() };
    return usd;
  }
  private async pool(token: string) {
    const p = (await this.fetchPairs(token))[0];
    if (!p?.priceUsd || !p.liquidity?.usd) throw new NoRouteError("aucune pool pour revendre");
    return { price: p.priceUsd, side: p.liquidity.usd / 2, tax: this.taxes.get(token) ?? { buy: 0, sell: 0 } };
  }
  async buy(token: string, eth: number): Promise<bigint> {
    const p = await this.pool(token), usd = eth * (await this.ethUsd()) * (1 - POOL_FEE);
    return BigInt(Math.floor((usd * impact(p.side, usd) * (1 - p.tax.buy)) / p.price * RAW));
  }
  async sell(token: string, raw: bigint): Promise<number> {
    const p = await this.pool(token), usd = (Number(raw) / RAW) * p.price * (1 - p.tax.sell);
    return (usd * impact(p.side, usd) * (1 - POOL_FEE)) / (await this.ethUsd());
  }
  /** Contrôle du contrat par GoPlus. null = token inconnu chez eux. */
  async security(token: string): Promise<Security | null> {
    const raw = z.object({ result: z.record(z.string(), z.unknown()).nullable().optional() }).parse(
      await fetchJson("GoPlus", `https://api.gopluslabs.io/api/v1/token_security/${this.chain.chainId}?contract_addresses=${token}`, {}, { limiter: securityLimiter }));
    const found = raw.result?.[token.toLowerCase()];
    if (!found) return null;
    const s = Security.parse(found);
    this.taxes.set(token, { buy: Number(s.buy_tax) || 0, sell: Number(s.sell_tax) || 0 });
    return s;
  }
  async check(token: string, pairs: Pair[], cfg: Config["safety"]): Promise<string[]> {
    const s = await this.security(token);
    if (!s) return ["sécurité impossible à vérifier"];
    return judgeToken(s, pairs[0]?.liquidityUsd ?? null, cfg);
  }
}
const securityLimiter = new RateLimiter(2100);
