import type { Config } from "./config.ts";
import { NoRouteError } from "./market.ts";
import { sleep } from "./http.ts";
import { dayOf } from "./store.ts";
import { UncertainError } from "./trader.ts";
import { askPrice, type Answers } from "./questions.ts";
import type { Filter } from "./refused.ts";
import type { NarrativeResult, Pair, PendingBuy, Position, State, WalletTrade } from "./types.ts";

const MIN = 60_000;
/** Une vraie vente partielle plutôt qu'un simple allègement. */
const MEANINGFUL_SELL = 0.5;
/** Sans route de vente pendant ce temps, la position est considérée perdue. */
const NO_ROUTE_WRITE_OFF_MS = 10 * MIN;
const RETRY_AFTER_ERROR_MS = MIN;
/** Après ce délai, une transaction envoyée est soit exécutée, soit expirée. */
const PENDING_SETTLE_MS = 4 * MIN;
/** Juste après un mouvement, un RPC en retard peut encore afficher l'ancien solde. */
const TRUST_BALANCE_AFTER_MS = MIN;

/** Exécution avec de l'argent réel. Absent = simulation. */
export interface LiveExecution {
  reserveSol: number;
  buy(mint: string, sol: number): Promise<{ raw: bigint; costSol: number }>;
  sell(mint: string, raw: bigint, failures: number): Promise<number>;
  balance(mint: string): Promise<bigint>;
  solBalance(): Promise<number>;
}

export interface Deps {
  getPairs(mint: string): Promise<Pair[]>;
  /** Raisons de refus ; vide = accepté. Une erreur bloque l'achat. */
  checkSafety(mint: string, pairs: Pair[]): Promise<string[]>;
  /** Copies, créateur et bonne version. Une erreur bloque l'achat. */
  askCopies?(mint: string, pair: Pair): Promise<Answers>;
  /** Avis d'un site spécialisé dans les rugs. Une erreur bloque l'achat. */
  askRug?(mint: string): Promise<Answers>;
  /** null = pas de clé API. */
  narrative: ((pair: Pair) => Promise<NarrativeResult>) | null;
  /** Wallets suivis qui font perdre de l'argent au bot, d'après ses propres trades. */
  weakWallets?(): Set<string>;
  quoteBuy(mint: string, sol: number): Promise<bigint>;
  quoteSell(mint: string, raw: bigint): Promise<number>;
  save(state: State): void;
  journal(entry: object): void;
  notify(text: string): void;
  log(text: string): void;
  now(): number;
  live?: LiveExecution;
  /** Monnaie du réseau. Les champs « Sol » sont dans cette monnaie. */
  unit?: string;
}

/** Argent fictif maximum sur un réseau. */
const MAX_FUNDS = 100_000;
/** Réglage automatique : part du solde misée par trade, et perdue au plus dans la journée avant de bloquer les achats. */
const AUTO_STAKE = 0.1, AUTO_DAILY_LOSS = 0.15;

const errText = (e: unknown) => (e instanceof Error ? e.message.split("\n")[0]!.slice(0, 200) : String(e));

/** Gain en % de ce qui reste à vendre : c'est lui qui déclenche stop-loss et prises de profit. */
export const gainPct = (p: Position) => (p.valueSol / (p.costSol * (Number(p.remainingRaw) / Number(p.initialRaw))) - 1) * 100;

export class Engine {
  readonly state: State;
  private cfg: Config;
  private d: Deps;
  private entering = new Set<string>();
  private closing = new Set<string>();
  private failures = new Map<string, number>();
  private labels: Map<string, string>;
  private tag: string;
  private inflight = new Set<Promise<void>>();
  private buying = new Set<string>();
  private selling = new Set<string>();
  private sellFailures = new Map<string, { count: number; retryAt: number }>();
  private panics = 0;
  private closed = false;
  private base: { stake: number; dailyLoss: number; stopLossPct: number; protectAfterPct: number; takeProfits: { gainPct: number; sellPct: number }[] };
  private movedAt = 0;

  constructor(cfg: Config, state: State, deps: Deps) {
    this.cfg = cfg; this.state = state; this.d = deps;
    this.tag = deps.live ? "[RÉEL]" : "[SIMULATION]";
    this.labels = new Map();
    this.relabel();
    this.base = { stake: cfg.entry.positionSol, dailyLoss: cfg.risk.maxDailyLossSol, stopLossPct: cfg.exit.stopLossPct, protectAfterPct: cfg.exit.protectAfterPct, takeProfits: cfg.exit.takeProfits };
    this.tune();
  }

  private sum(n: number) { return `${n.toFixed(4)} ${this.d.unit ?? "SOL"}`; }
  private signed(n: number) { return `${n >= 0 ? "+" : ""}${this.sum(n)}`; }

  /** À appeler quand la liste de wallets de la configuration a changé. */
  relabel() { this.labels = new Map(this.cfg.wallets.map((w) => [w.address, w.label])); }

  equity() { return this.state.cashSol + Object.values(this.state.positions).reduce((s, p) => s + p.valueSol, 0); }

  /** Réglages en cours, pour la page. */
  settings() {
    const { entry, risk, exit } = this.cfg;
    return { auto: this.auto, stake: entry.positionSol, dailyLoss: risk.maxDailyLossSol, stopLossPct: exit.stopLossPct, takeProfits: exit.takeProfits.map((t) => t.gainPct), protectAfterPct: exit.protectAfterPct, maxStake: this.d.live ? this.base.stake : null, maxDailyLoss: this.d.live ? this.base.dailyLoss : null };
  }
  private get auto() { return !this.state.money || this.state.money.auto === true; }

  /** Applique les réglages. En automatique, la mise suit le solde sans dépasser la limite de départ. */
  private tune() {
    const b = this.base, eq = this.equity();
    // En argent réel, les limites choisies à l'activation ne peuvent pas être dépassées.
    const cap = (n: number, max: number) => (this.d.live ? Math.min(n, max) : n);
    const stake = this.auto ? Math.min(b.stake, Math.max(b.stake / 4, eq * AUTO_STAKE)) : cap(this.state.money!.stake ?? b.stake, b.stake);
    this.cfg.entry.positionSol = stake;
    this.cfg.risk.maxDailyLossSol = this.auto ? Math.min(b.dailyLoss, Math.max(stake, eq * AUTO_DAILY_LOSS)) : cap(this.state.money!.dailyLoss ?? b.dailyLoss, b.dailyLoss);
    const x = this.auto ? {} : this.state.money!;
    this.cfg.exit.stopLossPct = x.stopLossPct ?? b.stopLossPct;
    this.cfg.exit.protectAfterPct = x.protectAfterPct ?? b.protectAfterPct;
    this.cfg.exit.takeProfits = b.takeProfits.map((t, i) => ({ sellPct: t.sellPct, gainPct: x.takeProfits?.[i] ?? t.gainPct }));
  }

  /** Un dépôt ou un retrait n'est ni un gain ni une perte. */
  private deposit(n: number) {
    this.rollDay();
    this.state.cashSol += n; this.state.startingSol += n; this.state.day.startEquity += n;
    this.tune();
    this.d.save(this.state);
  }

  /** Simulation : ajoute (ou retire, si négatif) de l'argent fictif. */
  addFunds(n: number) {
    if (this.d.live) throw new Error("En argent réel, envoie des SOL sur le wallet du bot.");
    if (!Number.isFinite(n) || n === 0 || Math.abs(n) > MAX_FUNDS) throw new Error("Entre un montant plus grand que 0.");
    if (this.state.cashSol + n < 0) throw new Error(`Tu ne peux pas retirer autant : il reste ${this.sum(this.state.cashSol)} disponibles.`);
    if (this.equity() + n > MAX_FUNDS) throw new Error(`Le maximum est ${MAX_FUNDS} ${this.d.unit ?? "SOL"}.`);
    this.deposit(n);
    this.d.log(`${n > 0 ? "Fonds ajoutés" : "Fonds retirés"} : ${this.sum(Math.abs(n))}, argent fictif`);
  }

  /** Rend la main au bot pour la mise, le stop loss et les take profit. */
  setAuto() {
    this.rollDay();
    this.state.money = { auto: true };
    this.tune(); this.unblock();
    const m = this.settings();
    this.d.log(`Réglage automatique : mise ${this.sum(m.stake)}, stop loss −${m.stopLossPct} %, take profit ${m.takeProfits.map((t) => `+${t} %`).join(", ")}.`);
  }

  /** Réglages choisis à la main. Ils valent aussi pour les trades déjà ouverts. */
  setMoney(m: { stake: number; dailyLoss: number; stopLossPct: number; takeProfits: number[]; protectAfterPct: number }) {
    const b = this.base, unit = this.d.unit ?? "SOL";
    if (!(m.stake > 0) || !(m.dailyLoss > 0) || m.stake > MAX_FUNDS || m.dailyLoss > MAX_FUNDS) throw new Error("La mise et la perte du jour doivent être plus grandes que 0.");
    if (this.d.live && m.stake > b.stake) throw new Error(`La mise maximum choisie à l'activation est de ${b.stake} ${unit}. Pour monter plus haut, reviens en simulation, efface la clé et réactive.`);
    if (this.d.live && m.dailyLoss > b.dailyLoss) throw new Error(`La perte du jour maximum choisie à l'activation est de ${b.dailyLoss} ${unit}. Pour monter plus haut, reviens en simulation, efface la clé et réactive.`);
    if (!(m.stopLossPct >= 5 && m.stopLossPct <= 90)) throw new Error("Le stop loss doit être entre 5 et 90 %.");
    if (m.takeProfits.length !== b.takeProfits.length || m.takeProfits.some((t, i) => !(t > 0 && t <= 10_000) || (i > 0 && t <= m.takeProfits[i - 1]!))) throw new Error("Chaque take profit doit être plus grand que le précédent, par exemple 50, 100, 300.");
    if (!(m.protectAfterPct >= 0 && m.protectAfterPct <= 1000)) throw new Error("La protection doit être entre 0 et 1000 %. Mets 0 pour l'enlever.");
    this.rollDay();
    this.state.money = { ...m, auto: false };
    this.tune(); this.unblock();
    this.d.log(`Réglages changés : mise ${this.sum(m.stake)}, stop loss −${m.stopLossPct} %, take profit ${m.takeProfits.map((t) => `+${t} %`).join(", ")}.`);
  }
  private unblock() {
    if (this.state.day.startEquity - this.equity() < this.cfg.risk.maxDailyLossSol) this.state.day.halted = false;
    this.d.save(this.state);
  }

  /** Argent réel : compte un dépôt fait pendant que le bot tourne. Renvoie l'écart trouvé. */
  async findDeposit(): Promise<number> {
    const live = this.d.live;
    if (!live) throw new Error("Seulement en argent réel.");
    const busy = () => this.entering.size + this.buying.size + this.selling.size + this.closing.size + Object.keys(this.state.positions).length + Object.keys(this.state.pendingBuys ?? {}).length > 0;
    const wait = new Error("Le bot a un trade en cours. Ton dépôt sera compté quand ce trade sera fini : réessaie à ce moment-là.");
    // Juste après un trade, le réseau peut encore donner l'ancien solde.
    if (busy() || this.d.now() - this.movedAt < 60_000) throw wait;
    const before = this.state.cashSol, delta = (await live.solBalance()) - before;
    if (busy() || this.state.cashSol !== before) throw wait;
    if (Math.abs(delta) > 1e-6) {
      this.deposit(delta);
      this.d.notify(`${this.tag} ${delta > 0 ? "Dépôt reçu" : "Retrait vu"} : ${this.sum(Math.abs(delta))}. Mise par trade : ${this.sum(this.cfg.entry.positionSol)}, stop loss −${this.cfg.exit.stopLossPct} %.`);
    }
    return delta;
  }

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
    if (this.liveBuyers(t.mint).length < this.cfg.entry.minWallets) void this.setPrice(t.mint);
    await this.tryEnter(t.mint);
  }

  /** Note la valorisation au premier achat repéré. Sans réponse, elle sera notée au moment d'acheter. */
  private async setPrice(mint: string, pairs?: Pair[]) {
    if (this.state.firstFdv?.[mint]) return;
    const fdv = (pairs ?? await this.d.getPairs(mint).catch(() => []))[0]?.fdvUsd;
    if (fdv && !this.state.firstFdv?.[mint]) (this.state.firstFdv ??= {})[mint] = fdv;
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
    if (this.closed) return "arrêt du bot";
    if (s.positions[mint]) return "déjà en position";
    const pending = s.pendingBuys ?? {};
    if (pending[mint]) return "achat déjà envoyé";
    if (s.paused) return "bot en pause";
    if (s.day.halted) return "perte maximale du jour atteinte";
    if ((s.cooldowns[mint] ?? 0) > this.d.now()) return "token en délai d'attente";
    if (Object.keys(s.positions).length + Object.keys(pending).length >= e.maxPositions) return "nombre maximal de positions atteint";
    const committed = Object.values(pending).reduce((sum, b) => sum + b.costSol, 0) + (this.d.live?.reserveSol ?? 0);
    if (s.cashSol - committed < size + this.cfg.costs.networkFeeSol) return this.d.live ? "solde du wallet insuffisant" : "solde fictif insuffisant";
    return null;
  }

  private reject(mint: string, name: string, why: string, filters: Filter[] = [], waitMs = this.cfg.entry.cooldownMinutes * MIN) {
    this.state.cooldowns[mint] = this.d.now() + waitMs;
    this.d.save(this.state);
    this.d.log(`Refusé ${name} (${mint}) : ${why}`);
    this.d.journal({ type: "reject", at: this.d.now(), mint, name, why, ...(filters.length ? { filters } : {}) });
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
      if (!pair) return this.reject(mint, name, "aucune pool connue", [], RETRY_AFTER_ERROR_MS);
      name = pair.symbol.replace(/\s+/g, " ").slice(0, 30);
      const q = this.cfg.questions;
      await this.setPrice(mint, pairs);
      const price = q.enabled ? askPrice(pair, this.state.firstFdv?.[mint] ?? null, q) : [];
      if (price.length) return this.reject(mint, name, price.join(" ; "), ["price"]);
      const problems = await this.d.checkSafety(mint, pairs);
      if (problems.length) return this.reject(mint, name, problems.join(" ; "), ["safety"]);
      const [rug, copies] = await Promise.all([this.cfg.rugcheck.enabled ? this.d.askRug?.(mint) : undefined, q.enabled ? this.d.askCopies?.(mint, pair) : undefined]);
      const found = [...(rug?.problems ?? []), ...(copies?.problems ?? [])];
      if (found.length) return this.reject(mint, name, found.join(" ; "), [...(rug?.problems.length ? ["rug" as const] : []), ...(copies?.problems.length ? ["copies" as const] : [])]);

      const n = await this.rateNarrative(pair);
      if (n.score !== null && n.score < this.cfg.narrative.blockBelow) return this.reject(mint, name, n.text, ["narrative"]);
      const signed = this.liveBuyers(mint), weak = this.d.weakWallets?.(), bad = signed.filter((w) => weak?.has(w));
      const careful = bad.length > 0 && bad.length * 2 >= signed.length;
      const size = (n.score !== null && n.score >= this.cfg.narrative.fullSizeFrom ? full : full / 2) / (careful ? 2 : 1);

      const keep = 1 - this.cfg.costs.slippagePct / 100;
      const quoted = await this.d.quoteBuy(mint, size);
      const raw = (quoted * BigInt(Math.round(keep * 10_000))) / 10_000n;
      if (raw <= 0n) return this.reject(mint, name, "quantité nulle");
      const back = await this.d.quoteSell(mint, quoted);
      const loss = (1 - back / size) * 100;
      if (loss > this.cfg.safety.maxRoundTripLossPct) return this.reject(mint, name, `aller-retour trop coûteux (${loss.toFixed(1)}%)`, ["resale"]);

      // L'analyse a pris du temps : un wallet a pu revendre, ou la pause être demandée.
      const late = this.blocker(mint, size);
      if (late) return this.d.log(`Achat de ${name} annulé : ${late}`);

      const buyers = this.liveBuyers(mint);
      const cost = size + this.cfg.costs.networkFeeSol;
      const reason = `${buyers.map((w) => this.labels.get(w) ?? w).join(", ")} ont acheté. ${rug ? `${rug.text} ` : ""}${copies ? `${copies.text} ` : ""}${n.text}${careful ? ` Mise divisée par deux : ${bad.map((w) => this.labels.get(w) ?? w).join(", ")} fait perdre de l'argent au bot.` : ""}`;
      if (this.d.live) return await this.track(this.liveBuy(this.d.live, mint, size, { at: this.d.now(), name, costSol: cost, buyers, reason }));
      this.open(mint, { at: this.d.now(), name, costSol: cost, buyers, reason }, raw, cost, back * keep);
    } catch (e) {
      this.reject(mint, name, `vérification impossible : ${errText(e)}`, e instanceof NoRouteError ? ["resale"] : [], e instanceof NoRouteError ? undefined : RETRY_AFTER_ERROR_MS);
    } finally {
      this.entering.delete(mint);
    }
  }

  private open(mint: string, b: PendingBuy, raw: bigint, costSol: number, valueSol: number) {
    this.state.cashSol -= costSol;
    this.movedAt = this.d.now();
    this.state.positions[mint] = {
      mint, symbol: b.name, openedAt: this.d.now(), costSol,
      initialRaw: String(raw), remainingRaw: String(raw), realizedSol: 0, takeProfitsHit: 0,
      valueSol, buyers: b.buyers, sellers: [], noRouteSince: null, reason: b.reason,
    };
    delete this.state.pendingBuys?.[mint];
    this.d.save(this.state);
    this.d.journal({ type: "buy", at: this.d.now(), mint, name: b.name, costSol, buyers: b.buyers, reason: b.reason });
    this.d.notify(`${this.tag} Achat ${b.name} : ${this.sum(costSol)}\n${b.reason}\n${mint}`);
  }

  private track(work: Promise<void>): Promise<void> {
    this.inflight.add(work);
    return work.finally(() => this.inflight.delete(work));
  }

  /** Plus aucun nouvel achat ; se résout quand les transactions en cours sont réglées. */
  async close(): Promise<void> {
    this.closed = true;
    while (this.inflight.size) await Promise.allSettled([...this.inflight]);
  }

  private async liveBuy(live: LiveExecution, mint: string, size: number, b: PendingBuy) {
    const panics = this.panics;
    // Enregistré avant l'envoi : si le bot est coupé ici, il retrouvera le token au redémarrage.
    (this.state.pendingBuys ??= {})[mint] = b;
    this.d.save(this.state);
    this.buying.add(mint);
    try {
      const r = await live.buy(mint, size);
      this.open(mint, b, r.raw, r.costSol, r.costSol);
      if (this.panics !== panics) this.state.positions[mint]!.exiting = "arrêt d'urgence";
    } catch (e) {
      if (e instanceof UncertainError) {
        this.d.notify(`${this.tag} Achat de ${b.name} : ${e.message}. Je vérifie le solde dans quelques minutes.`);
        return;
      }
      delete this.state.pendingBuys![mint];
      this.reject(mint, b.name, `achat non exécuté : ${errText(e)}`);
    } finally {
      this.buying.delete(mint);
    }
  }

  /** Règle les achats dont le résultat était inconnu, d'après le solde réel. */
  private async resolvePending(live: LiveExecution) {
    for (const [mint, b] of Object.entries(this.state.pendingBuys ?? {})) {
      if (this.buying.has(mint) || this.d.now() - b.at < PENDING_SETTLE_MS) continue;
      const raw = await live.balance(mint);
      if (raw > 0n) this.open(mint, { ...b, reason: `${b.reason} (coût estimé)` }, raw, b.costSol, b.costSol);
      else { delete this.state.pendingBuys![mint]; this.reject(mint, b.name, "achat jamais exécuté"); }
    }
  }

  /** Mode réel, au démarrage : aligne l'état enregistré sur ce que contient vraiment le wallet. */
  async recover(): Promise<void> {
    const live = this.d.live;
    if (!live) return;
    this.rollDay();
    const last = Math.max(0, ...Object.values(this.state.pendingBuys ?? {}).map((b) => b.at));
    const wait = last + PENDING_SETTLE_MS - this.d.now();
    if (wait > 0) { this.d.log(`Un achat était en cours à l'arrêt. J'attends ${Math.ceil(wait / 1000)} s pour connaître son résultat.`); await sleep(wait); }
    await this.resolvePending(live);
    for (const p of Object.values(this.state.positions)) await this.alignWithWallet(live, p);
    // L'écart restant vient d'un dépôt ou d'un retrait : ce n'est ni un gain ni une perte.
    const delta = (await live.solBalance()) - this.state.cashSol;
    this.deposit(delta);
  }

  /** Une partie a pu être vendue sans être enregistrée (coupure, ou vente à la main). */
  private async alignWithWallet(live: LiveExecution, p: Position) {
    const held = await live.balance(p.mint), expected = BigInt(p.remainingRaw);
    if (held >= expected || this.d.now() - (p.movedAt ?? p.openedAt) < TRUST_BALANCE_AFTER_MS) return;
    const missing = expected - held;
    this.settle(p, missing, p.valueSol * (Number(missing) / Number(expected)), "déjà vendu d'après le wallet, montant estimé");
  }

  private async liveSell(live: LiveExecution, p: Position, amount: bigint, why: string, takeProfitsHit?: number) {
    this.selling.add(p.mint);
    const failures = this.sellFailures.get(p.mint)?.count ?? 0;
    try {
      await this.alignWithWallet(live, p);
      const left = BigInt(p.remainingRaw);
      if (left === 0n) return;
      const selling = amount > left ? left : amount;
      const received = await live.sell(p.mint, selling, failures);
      if (takeProfitsHit !== undefined) p.takeProfitsHit = takeProfitsHit;
      p.movedAt = this.d.now();
      this.sellFailures.delete(p.mint);
      this.settle(p, selling, received, why);
    } catch (e) {
      // Résultat inconnu : on laisse passer l'expiration, puis le solde dira ce qui s'est passé.
      const wait = e instanceof UncertainError ? MIN : Math.min(3000 * 2 ** failures, MIN);
      this.sellFailures.set(p.mint, { count: failures + 1, retryAt: this.d.now() + wait });
      this.d.log(`Vente de ${p.symbol} ratée (essai ${failures + 1}) : ${errText(e)}`);
      if (failures === 2) this.d.notify(`${this.tag} Je n'arrive pas à vendre ${p.symbol} : ${errText(e)}. Je continue d'essayer. Tu peux aussi le vendre toi-même dans Phantom.\n${p.mint}`);
    } finally {
      this.selling.delete(p.mint);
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
    if (this.d.live) await this.resolvePending(this.d.live).catch((e) => this.d.log(`Achat en attente : ${errText(e)}`));
    for (const mint of Object.keys(this.state.positions)) await this.manage(mint);
    const loss = this.state.day.startEquity - this.equity();
    if (!this.state.day.halted && loss >= this.cfg.risk.maxDailyLossSol) {
      this.state.day.halted = true;
      this.d.notify(`${this.tag} Perte du jour : ${this.sum(loss)}. Plus aucun achat avant demain (UTC). Les positions ouvertes restent gérées.`);
    }
    this.d.save(this.state);
  }

  async panic(): Promise<void> {
    this.panics++;
    if (this.d.live) for (const p of Object.values(this.state.positions)) p.exiting = "arrêt d'urgence"; // retenté jusqu'à la vente
    this.setPaused(true);
    const mints = Object.keys(this.state.positions);
    this.d.notify(`${this.tag} Arrêt d'urgence : achats en pause, vente de ${mints.length} position(s).`);
    for (const mint of mints) await this.manage(mint, "arrêt d'urgence");
  }

  private async manage(mint: string, force?: string) {
    const p = this.state.positions[mint];
    if (!p || this.selling.has(mint)) return;
    if (this.closing.has(mint)) {
      if (force && !this.d.live) this.d.notify(`${this.tag} ${p.symbol} est déjà en cours de traitement. Vérifie avec /status.`);
      return;
    }
    this.closing.add(mint);
    try {
      const remaining = BigInt(p.remainingRaw), initial = BigInt(p.initialRaw);
      p.valueSol = this.net(await this.d.quoteSell(mint, remaining));
      p.noRouteSince = null;
      this.failures.delete(mint);
      const gain = gainPct(p);
      p.peakPct = Math.max(p.peakPct ?? 0, gain);

      const live = this.d.live;
      if (live && (this.sellFailures.get(mint)?.retryAt ?? 0) > this.d.now()) return;
      const why = force ?? p.exiting ?? this.exitReason(p, gain);
      if (why && live) {
        p.exiting = why;
        void this.track(this.liveSell(live, p, remaining, `${why} (${gain.toFixed(0)}%)`));
        return;
      }
      if (why) return this.settle(p, remaining, p.valueSol, `${why} (${gain.toFixed(0)}%)`);

      const tps = this.cfg.exit.takeProfits;
      let hit = p.takeProfitsHit, pctToSell = 0;
      while (hit < tps.length && gain >= tps[hit]!.gainPct) pctToSell += tps[hit++]!.sellPct;
      if (!pctToSell) return;
      const target = (initial * BigInt(Math.round(pctToSell * 100))) / 10_000n;
      const allSold = tps.slice(0, hit).reduce((s, t) => s + t.sellPct, 0) >= 100;
      const amount = allSold || target > remaining ? remaining : target;
      if (live) {
        void this.track(this.liveSell(live, p, amount, `prise de profit (+${gain.toFixed(0)}%)`, hit));
        return;
      }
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
    if (x.protectAfterPct > 0 && (p.peakPct ?? 0) >= x.protectAfterPct && gain <= 0) return "protection : revenu au prix d'achat";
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
      if (n === 5) this.d.notify(`${this.tag} Prix de ${p.symbol} indisponible depuis 5 essais. Le stop-loss ne peut pas agir pour l'instant.`);
    }
    this.d.log(`Prix de ${p.symbol} indisponible : ${errText(e)}`);
    if (force && !this.d.live) this.d.notify(`${this.tag} ${p.symbol} n'a pas pu être vendu : ${errText(e)}. Relance l'arrêt d'urgence.`);
  }

  /** Produit net après glissement et frais. */
  private net(gross: number) {
    return Math.max(0, gross * (1 - this.cfg.costs.slippagePct / 100) - this.cfg.costs.networkFeeSol);
  }

  private settle(p: Position, amount: bigint, proceeds: number, why: string) {
    const before = BigInt(p.remainingRaw), left = before - amount;
    this.state.cashSol += proceeds;
    this.movedAt = this.d.now();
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
      ? { type: "close", at: this.d.now(), mint: p.mint, name: p.symbol, proceedsSol: proceeds, costSol: p.costSol, pnlSol: pnl, openedAt: p.openedAt, buyers: p.buyers, why }
      : { type: "partial", at: this.d.now(), mint: p.mint, name: p.symbol, proceedsSol: proceeds, why });
    this.d.notify(`${this.tag} ${done ? "Vente" : "Vente partielle"} ${p.symbol} : ${this.sum(proceeds)}\nRaison : ${why}${done ? `\nRésultat : ${this.signed(pnl)}` : ""}`);
  }

  private rollDay() {
    const date = dayOf(this.d.now());
    if (this.state.day.date !== date) this.state.day = { date, startEquity: this.equity(), halted: false, narratives: 0 };
    else return;
    this.tune();
  }

  private prune() {
    const since = this.d.now() - this.cfg.entry.windowMinutes * MIN;
    for (const [m, list] of Object.entries(this.state.signals)) {
      const live = list.filter((s) => s.at >= since);
      if (live.length) this.state.signals[m] = live; else delete this.state.signals[m];
    }
    for (const m of Object.keys(this.state.firstFdv ?? {})) if (!this.state.signals[m]) delete this.state.firstFdv![m];
    for (const [m, until] of Object.entries(this.state.cooldowns)) if (until <= this.d.now()) delete this.state.cooldowns[m];
  }

  status(): string {
    const s = this.state, eq = this.equity(), ps = Object.values(s.positions);
    return [
      `${this.tag} ${s.paused ? "En pause" : s.day.halted ? "Achats bloqués (perte du jour)" : "Actif"}`,
      `Total : ${this.sum(eq)} (${this.signed(eq - s.startingSol)} depuis le début, ${this.signed(eq - s.day.startEquity)} aujourd'hui)`,
      `Positions : ${ps.length}`,
      ...ps.map((p) => `- ${p.symbol} : ${this.signed(p.realizedSol + p.valueSol - p.costSol)}${p.noRouteSince ? " (invendable)" : ""}`),
    ].join("\n");
  }
}
