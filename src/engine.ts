import type { Config } from "./config.ts";
import { NoRouteError } from "./market.ts";
import { dayOf } from "./store.ts";
import type { NarrativeResult, Pair, Position, State, WalletTrade } from "./types.ts";

const MIN = 60_000;
/** Une vraie vente partielle plutôt qu'un simple allègement. */
const MEANINGFUL_SELL = 0.5;
/** Sans route de vente pendant ce temps, la position est considérée perdue. */
const NO_ROUTE_WRITE_OFF_MS = 10 * MIN;
const RETRY_AFTER_ERROR_MS = MIN;

export interface Deps {
  getPairs(mint: string): Promise<Pair[]>;
  /** Raisons de refus ; vide = accepté. Une erreur bloque l'achat. */
  checkSafety(mint: string, pairs: Pair[]): Promise<string[]>;
  /** null = pas de clé API. */
  narrative: ((pair: Pair) => Promise<NarrativeResult>) | null;
  quoteBuy(mint: string, sol: number): Promise<bigint>;
  quoteSell(mint: string, raw: bigint): Promise<number>;
  save(state: State): void;
  journal(entry: object): void;
  notify(text: string): void;
  log(text: string): void;
  now(): number;
}

const sol = (n: number) => `${n.toFixed(4)} SOL`;
const signed = (n: number) => `${n >= 0 ? "+" : ""}${sol(n)}`;
const errText = (e: unknown) => (e instanceof Error ? e.message.split("\n")[0]!.slice(0, 200) : String(e));

export class Engine {
  readonly state: State;
  private cfg: Config;
  private d: Deps;
  private entering = new Set<string>();
  private closing = new Set<string>();
  private failures = new Map<string, number>();
  private labels: Map<string, string>;

  constructor(cfg: Config, state: State, deps: Deps) {
    this.cfg = cfg; this.state = state; this.d = deps;
    this.labels = new Map(cfg.wallets.map((w) => [w.address, w.label]));
  }

  equity() { return this.state.cashSol + Object.values(this.state.positions).reduce((s, p) => s + p.valueSol, 0); }

  setPaused(paused: boolean) { this.state.paused = paused; this.d.save(this.state); }

  /** À appeler pour chaque trade d'un wallet suivi. La promesse se résout une fois l'analyse finie. */
  async onTrade(t: WalletTrade): Promise<void> {
    const { signals, positions } = this.state;
    if (t.side === "sell") {
      if (t.fraction < MEANINGFUL_SELL) return;
      if (signals[t.mint]) signals[t.mint] = signals[t.mint]!.filter((s) => s.wallet !== t.wallet);
      const p = positions[t.mint];
      if (p && p.buyers.includes(t.wallet) && !p.sellers.includes(t.wallet)) p.sellers.push(t.wallet);
      this.d.save(this.state);
      return; // la sortie se fait au prochain tick()
    }
    if (this.d.now() - t.at > this.cfg.entry.windowMinutes * MIN) return;
    signals[t.mint] = [...(signals[t.mint] ?? []).filter((s) => s.wallet !== t.wallet), { wallet: t.wallet, at: t.at }];
    this.d.save(this.state);
    this.d.log(`${this.labels.get(t.wallet) ?? t.wallet} achète ${t.mint}`);
    await this.tryEnter(t.mint);
  }

  private liveBuyers(mint: string): string[] {
    const since = this.d.now() - this.cfg.entry.windowMinutes * MIN;
    return (this.state.signals[mint] ?? []).filter((s) => s.at >= since).map((s) => s.wallet);
  }

  /** Raison qui empêche d'entrer maintenant, ou null. */
  private blocker(mint: string, size: number): string | null {
    this.rollDay();
    const s = this.state, e = this.cfg.entry;
    if (this.liveBuyers(mint).length < e.minWallets) return "pas assez de wallets acheteurs";
    if (s.positions[mint]) return "déjà en position";
    if (s.paused) return "bot en pause";
    if (s.day.halted) return "perte maximale du jour atteinte";
    if ((s.cooldowns[mint] ?? 0) > this.d.now()) return "token en délai d'attente";
    if (Object.keys(s.positions).length >= e.maxPositions) return "nombre maximal de positions atteint";
    if (s.cashSol < size + this.cfg.costs.networkFeeSol) return "solde fictif insuffisant";
    return null;
  }

  private reject(mint: string, name: string, why: string, waitMs = this.cfg.entry.cooldownMinutes * MIN) {
    this.state.cooldowns[mint] = this.d.now() + waitMs;
    this.d.save(this.state);
    this.d.log(`Refusé ${name} (${mint}) : ${why}`);
    this.d.journal({ type: "reject", at: this.d.now(), mint, name, why });
  }

  private async tryEnter(mint: string) {
    if (this.entering.has(mint)) return;
    const full = this.cfg.entry.positionSol;
    const why = this.blocker(mint, full);
    if (why) { this.d.log(`Pas d'achat de ${mint} : ${why}`); return; }
    this.entering.add(mint);
    let name = mint;
    try {
      const pairs = await this.d.getPairs(mint);
      const pair = pairs[0];
      if (!pair) return this.reject(mint, name, "aucune pool connue", RETRY_AFTER_ERROR_MS);
      name = pair.symbol.replace(/\s+/g, " ").slice(0, 30);
      const problems = await this.d.checkSafety(mint, pairs);
      if (problems.length) return this.reject(mint, name, problems.join(" ; "));

      const n = await this.rateNarrative(pair);
      if (n.score !== null && n.score < this.cfg.narrative.blockBelow) return this.reject(mint, name, n.text);
      const size = n.score !== null && n.score >= this.cfg.narrative.fullSizeFrom ? full : full / 2;

      const keep = 1 - this.cfg.costs.slippagePct / 100;
      const quoted = await this.d.quoteBuy(mint, size);
      const raw = (quoted * BigInt(Math.round(keep * 10_000))) / 10_000n;
      if (raw <= 0n) return this.reject(mint, name, "quantité nulle");
      const back = await this.d.quoteSell(mint, quoted);
      const loss = (1 - back / size) * 100;
      if (loss > this.cfg.safety.maxRoundTripLossPct) return this.reject(mint, name, `aller-retour trop coûteux (${loss.toFixed(1)}%)`);

      // L'analyse a pris du temps : un wallet a pu revendre, ou la pause être demandée.
      const late = this.blocker(mint, size);
      if (late) return this.d.log(`Achat de ${name} annulé : ${late}`);

      const buyers = this.liveBuyers(mint);
      const cost = size + this.cfg.costs.networkFeeSol;
      const reason = `${buyers.map((w) => this.labels.get(w) ?? w).join(", ")} ont acheté. ${n.text}`;
      this.state.cashSol -= cost;
      this.state.positions[mint] = {
        mint, symbol: name, openedAt: this.d.now(), costSol: cost,
        initialRaw: String(raw), remainingRaw: String(raw), realizedSol: 0, takeProfitsHit: 0,
        valueSol: back * keep, buyers, sellers: [], noRouteSince: null, reason,
      };
      this.d.save(this.state);
      this.d.journal({ type: "buy", at: this.d.now(), mint, name, costSol: cost, reason });
      this.d.notify(`[SIMULATION] Achat ${name} : ${sol(cost)}\n${reason}\n${mint}`);
    } catch (e) {
      this.reject(mint, name, `vérification impossible : ${errText(e)}`, e instanceof NoRouteError ? undefined : RETRY_AFTER_ERROR_MS);
    } finally {
      this.entering.delete(mint);
    }
  }

  private async rateNarrative(pair: Pair): Promise<{ score: number | null; text: string }> {
    const half = (why: string) => ({ score: null, text: `Narrative non notée (${why}), mise réduite.` });
    if (!this.d.narrative) return half("pas de clé API");
    if (this.state.day.narratives >= this.cfg.narrative.maxPerDay) return half("quota du jour atteint");
    this.state.day.narratives++;
    try {
      const r = await this.d.narrative(pair);
      return { score: r.score, text: `Narrative ${r.score}/100, ${r.theme} : ${r.reason}` };
    } catch (e) {
      this.d.log(`Narrative en erreur : ${errText(e)}`);
      return half("erreur");
    }
  }

  /** Surveille les positions. Tourne aussi en pause et après la limite de perte. */
  async tick(): Promise<void> {
    this.rollDay();
    this.prune();
    for (const mint of Object.keys(this.state.positions)) await this.manage(mint);
    const loss = this.state.day.startEquity - this.equity();
    if (!this.state.day.halted && loss >= this.cfg.risk.maxDailyLossSol) {
      this.state.day.halted = true;
      this.d.notify(`[SIMULATION] Perte du jour : ${sol(loss)}. Plus aucun achat avant demain (UTC). Les positions ouvertes restent gérées.`);
    }
    this.d.save(this.state);
  }

  async panic(): Promise<void> {
    this.setPaused(true);
    const mints = Object.keys(this.state.positions);
    this.d.notify(`[SIMULATION] Arrêt d'urgence : achats en pause, vente de ${mints.length} position(s).`);
    for (const mint of mints) await this.manage(mint, "arrêt d'urgence");
  }

  private async manage(mint: string, force?: string) {
    const p = this.state.positions[mint];
    if (!p) return;
    if (this.closing.has(mint)) {
      if (force) this.d.notify(`[SIMULATION] ${p.symbol} est déjà en cours de traitement. Vérifie avec /status.`);
      return;
    }
    this.closing.add(mint);
    try {
      const remaining = BigInt(p.remainingRaw), initial = BigInt(p.initialRaw);
      p.valueSol = this.net(await this.d.quoteSell(mint, remaining));
      p.noRouteSince = null;
      this.failures.delete(mint);
      const basis = p.costSol * (Number(remaining) / Number(initial));
      const gain = (p.valueSol / basis - 1) * 100;

      const why = force ?? this.exitReason(p, gain);
      if (why) return this.settle(p, remaining, p.valueSol, `${why} (${gain.toFixed(0)}%)`);

      const tps = this.cfg.exit.takeProfits;
      let hit = p.takeProfitsHit, pctToSell = 0;
      while (hit < tps.length && gain >= tps[hit]!.gainPct) pctToSell += tps[hit++]!.sellPct;
      if (!pctToSell) return;
      const target = (initial * BigInt(Math.round(pctToSell * 100))) / 10_000n;
      const allSold = tps.slice(0, hit).reduce((s, t) => s + t.sellPct, 0) >= 100;
      const amount = allSold || target > remaining ? remaining : target;
      const proceeds = amount === remaining ? p.valueSol : this.net(await this.d.quoteSell(mint, amount));
      p.takeProfitsHit = hit;
      this.settle(p, amount, proceeds, `prise de profit (+${gain.toFixed(0)}%)`);
    } catch (e) {
      this.onQuoteError(p, e, force);
    } finally {
      this.closing.delete(mint);
    }
  }

  private exitReason(p: Position, gain: number): string | null {
    const x = this.cfg.exit;
    if (gain <= -x.stopLossPct) return "stop-loss";
    if (p.sellers.length >= x.walletsSellingToExit) return `${p.sellers.map((w) => this.labels.get(w) ?? w).join(", ")} a vendu`;
    if (this.d.now() - p.openedAt >= x.maxHoldMinutes * MIN) return "durée maximale";
    return null;
  }

  private onQuoteError(p: Position, e: unknown, force?: string) {
    if (e instanceof NoRouteError) {
      p.noRouteSince ??= this.d.now();
      p.valueSol = 0;
      if (this.d.now() - p.noRouteSince >= NO_ROUTE_WRITE_OFF_MS) return this.settle(p, BigInt(p.remainingRaw), 0, "invendable, compté comme perte totale");
    } else {
      // Panne réseau : le prix est inconnu, on garde la dernière valeur et on réessaie.
      const n = (this.failures.get(p.mint) ?? 0) + 1;
      this.failures.set(p.mint, n);
      if (n === 5) this.d.notify(`[SIMULATION] Prix de ${p.symbol} indisponible depuis 5 essais. Le stop-loss ne peut pas agir pour l'instant.`);
    }
    this.d.log(`Prix de ${p.symbol} indisponible : ${errText(e)}`);
    if (force) this.d.notify(`[SIMULATION] ${p.symbol} n'a pas pu être vendu : ${errText(e)}. Relance l'arrêt d'urgence.`);
  }

  /** Produit net après glissement et frais. */
  private net(gross: number) {
    return Math.max(0, gross * (1 - this.cfg.costs.slippagePct / 100) - this.cfg.costs.networkFeeSol);
  }

  private settle(p: Position, amount: bigint, proceeds: number, why: string) {
    const before = BigInt(p.remainingRaw), left = before - amount;
    this.state.cashSol += proceeds;
    p.realizedSol += proceeds;
    p.remainingRaw = String(left);
    p.valueSol = left === 0n ? 0 : p.valueSol * (Number(left) / Number(before));
    const pnl = p.realizedSol - p.costSol;
    const done = left === 0n;
    if (done) {
      delete this.state.positions[p.mint];
      delete this.state.signals[p.mint];
      this.state.cooldowns[p.mint] = this.d.now() + this.cfg.entry.cooldownMinutes * MIN;
    }
    this.d.save(this.state);
    this.d.journal(done
      ? { type: "close", at: this.d.now(), mint: p.mint, name: p.symbol, proceedsSol: proceeds, costSol: p.costSol, pnlSol: pnl, openedAt: p.openedAt, why }
      : { type: "partial", at: this.d.now(), mint: p.mint, name: p.symbol, proceedsSol: proceeds, why });
    this.d.notify(`[SIMULATION] ${done ? "Vente" : "Vente partielle"} ${p.symbol} : ${sol(proceeds)}\nRaison : ${why}${done ? `\nRésultat : ${signed(pnl)}` : ""}`);
  }

  private rollDay() {
    const date = dayOf(this.d.now());
    if (this.state.day.date !== date) this.state.day = { date, startEquity: this.equity(), halted: false, narratives: 0 };
  }

  private prune() {
    const since = this.d.now() - this.cfg.entry.windowMinutes * MIN;
    for (const [m, list] of Object.entries(this.state.signals)) {
      const live = list.filter((s) => s.at >= since);
      if (live.length) this.state.signals[m] = live; else delete this.state.signals[m];
    }
    for (const [m, until] of Object.entries(this.state.cooldowns)) if (until <= this.d.now()) delete this.state.cooldowns[m];
  }

  status(): string {
    const s = this.state, eq = this.equity(), ps = Object.values(s.positions);
    return [
      `[SIMULATION] ${s.paused ? "En pause" : s.day.halted ? "Achats bloqués (perte du jour)" : "Actif"}`,
      `Total : ${sol(eq)} (${signed(eq - s.startingSol)} depuis le début, ${signed(eq - s.day.startEquity)} aujourd'hui)`,
      `Positions : ${ps.length}`,
      ...ps.map((p) => `- ${p.symbol} : ${signed(p.realizedSol + p.valueSol - p.costSol)}${p.noRouteSince ? " (invendable)" : ""}`),
    ].join("\n");
  }
}
