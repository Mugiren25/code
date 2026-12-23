import { z } from "zod";
import { sleep } from "./http.ts";
import type { Jupiter } from "./market.ts";
import { TxSchema, type Rpc } from "./solana.ts";
import type { Wallet } from "./wallet.ts";

/** La transaction est peut-être passée : il faut regarder le solde avant de recommencer. */
export class UncertainError extends Error {}

const SYSTEM_PROGRAM = "11111111111111111111111111111111";
const LAMPORTS = 1e9;
/** Frais, priorité et ouverture de compte : au-delà, la transaction ne fait pas ce qu'on a demandé. */
const MAX_EXTRA_SOL = 0.01;
const BUY_SLIPPAGE_BPS = 500;
/** Une vente ratée est retentée avec plus de tolérance : rester bloqué coûte plus cher. */
const SELL_SLIPPAGE_BPS = [1000, 2000, 3500];
const PRIORITY_SOL = 0.001;

const Status = z.object({ value: z.array(z.object({ err: z.unknown(), confirmationStatus: z.string().nullable().optional() }).nullable()) });
const Simulation = z.object({ value: z.object({
  err: z.unknown(),
  accounts: z.array(z.object({ lamports: z.number(), owner: z.string() }).nullable()).nullable().optional(),
}) });
const TokenAccounts = z.object({ value: z.array(z.object({ account: z.object({ data: z.object({ parsed: z.object({
  info: z.object({ tokenAmount: z.object({ amount: z.string() }) }),
}) }) }) })) });

export interface TraderOptions { maxBuySol: number; pollMs?: number; giveUpMs?: number }

export class Trader {
  private rpc: Pick<Rpc, "call">;
  private jupiter: Pick<Jupiter, "swap">;
  private wallet: Wallet;
  private o: Required<TraderOptions>;
  constructor(rpc: Pick<Rpc, "call">, jupiter: Pick<Jupiter, "swap">, wallet: Wallet, o: TraderOptions) {
    this.rpc = rpc; this.jupiter = jupiter; this.wallet = wallet;
    this.o = { pollMs: 2000, giveUpMs: 180_000, ...o };
  }

  async solBalance(): Promise<number> {
    const r = await this.rpc.call("getBalance", [this.wallet.address, { commitment: "confirmed" }]);
    return z.object({ value: z.number() }).parse(r).value / LAMPORTS;
  }

  async balance(mint: string): Promise<bigint> {
    const r = await this.rpc.call("getTokenAccountsByOwner", [this.wallet.address, { mint }, { encoding: "jsonParsed", commitment: "confirmed" }]);
    return TokenAccounts.parse(r).value.reduce((s, a) => s + BigInt(a.account.data.parsed.info.tokenAmount.amount), 0n);
  }

  async buy(mint: string, sol: number): Promise<{ raw: bigint; costSol: number }> {
    if (!(sol > 0 && sol <= this.o.maxBuySol)) throw new Error("mise au-dessus de la limite du mode réel");
    const d = await this.execute(mint, "buy", BigInt(Math.round(sol * LAMPORTS)), BUY_SLIPPAGE_BPS, sol);
    return { raw: d.raw, costSol: -d.sol };
  }

  /** SOL réellement reçus, frais déduits. */
  async sell(mint: string, raw: bigint, failures: number): Promise<number> {
    const slippage = SELL_SLIPPAGE_BPS[Math.min(failures, SELL_SLIPPAGE_BPS.length - 1)]!;
    return (await this.execute(mint, "sell", raw, slippage, 0)).sol;
  }

  private async execute(mint: string, side: "buy" | "sell", amount: bigint, slippageBps: number, spendSol: number) {
    const swap = await this.jupiter.swap(side, mint, amount, slippageBps, this.wallet.address, PRIORITY_SOL * LAMPORTS);
    const tx = this.wallet.signTransaction(swap.transaction);
    await this.rehearse(tx.base64, spendSol);
    await this.confirm(tx, swap.lastValidBlockHeight);
    return this.outcome(tx.signature, mint);
  }

  /** Répétition sans envoi : refuse une transaction qui échouerait ou prendrait plus que prévu. */
  private async rehearse(base64: string, spendSol: number) {
    const before = await this.solBalance();
    const { value } = Simulation.parse(await this.rpc.call("simulateTransaction", [base64, {
      encoding: "base64", commitment: "confirmed", sigVerify: true, accounts: { encoding: "base64", addresses: [this.wallet.address] },
    }]));
    if (value.err) throw new Error(`répétition refusée : ${JSON.stringify(value.err).slice(0, 120)}`);
    const after = value.accounts?.[0];
    if (!after || after.owner !== SYSTEM_PROGRAM) throw new Error("répétition anormale : rien n'a été envoyé");
    const taken = before - after.lamports / LAMPORTS;
    if (taken > spendSol + MAX_EXTRA_SOL) throw new Error(`la transaction prendrait ${taken.toFixed(4)} SOL : rien n'a été envoyé`);
  }

  /** Renvoie toujours la même transaction signée : elle ne peut s'exécuter qu'une fois. */
  private async confirm(tx: { base64: string; signature: string }, lastValidBlockHeight: number) {
    const status = async (searchTransactionHistory: boolean) => {
      const s = Status.parse(await this.rpc.call("getSignatureStatuses", [[tx.signature], { searchTransactionHistory }])).value[0];
      if (s?.err) throw new SwapFailed(`transaction refusée par la blockchain : ${JSON.stringify(s.err).slice(0, 120)}`);
      return s?.confirmationStatus === "confirmed" || s?.confirmationStatus === "finalized";
    };
    const deadline = Date.now() + this.o.giveUpMs;
    while (Date.now() < deadline) {
      try {
        await this.rpc.call("sendTransaction", [tx.base64, { encoding: "base64", skipPreflight: true, maxRetries: 0 }]).catch(() => {});
        await sleep(this.o.pollMs);
        if (await status(false)) return;
        const height = z.number().parse(await this.rpc.call("getBlockHeight", [{ commitment: "confirmed" }]));
        if (height > lastValidBlockHeight + 10) {
          await sleep(this.o.pollMs);
          if (await status(true)) return;
          throw new SwapFailed("transaction expirée, jamais exécutée");
        }
      } catch (e) {
        if (e instanceof SwapFailed) throw e;
        await sleep(this.o.pollMs); // panne réseau : le résultat reste inconnu, on continue à regarder
      }
    }
    throw new UncertainError(`résultat inconnu pour la transaction ${tx.signature}`);
  }

  /** Montants réels, lus dans la transaction exécutée. */
  private async outcome(signature: string, mint: string): Promise<{ raw: bigint; sol: number }> {
    for (let i = 0; i < 15; i++) {
      const raw = await this.rpc.call("getTransaction", [signature, {
        commitment: "confirmed", encoding: "jsonParsed", maxSupportedTransactionVersion: 1,
      }]).catch(() => null);
      const tx = TxSchema.safeParse(raw);
      if (tx.success) {
        const { meta, transaction } = tx.data;
        const i = transaction.message.accountKeys.findIndex((k) => k.pubkey === this.wallet.address);
        const held = (list: typeof meta.preTokenBalances) => (list ?? [])
          .filter((b) => b.owner === this.wallet.address && b.mint === mint)
          .reduce((s, b) => s + BigInt(b.uiTokenAmount.amount), 0n);
        return {
          raw: held(meta.postTokenBalances) - held(meta.preTokenBalances),
          sol: (meta.postBalances[i]! - meta.preBalances[i]!) / LAMPORTS,
        };
      }
      await sleep(this.o.pollMs);
    }
    throw new UncertainError(`transaction ${signature} passée, montants encore inconnus`);
  }
}

class SwapFailed extends Error {}
