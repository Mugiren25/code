/** Un bot de simulation pour un réseau autre que Solana, avec ses wallets, son argent fictif et ses trades à lui. */
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { Charts } from "./charts.ts";
import type { Config } from "./config.ts";
import { dayData, dayText, type Period } from "./daily.ts";
import { Engine, type Deps } from "./engine.ts";
import { EvmMarket, EvmRpc, EvmWatcher, type EvmChain } from "./evm.ts";
import { createEvmScanner } from "./evmscan.ts";
import { History } from "./history.ts";
import { askCopies, dexSearches, gather } from "./questions.ts";
import { dexQuotes, Refused } from "./refused.ts";
import type { Report } from "./scan.ts";
import { newState, Store } from "./store.ts";
import { SUGGESTED } from "./suggested.ts";
import { Board, type Action } from "./web.ts";

export const MAX_WALLETS = 100;
export interface Tracked { address: string; label: string }
const Saved = z.object({ minWallets: z.number().int().min(1), wallets: z.array(z.object({ address: z.string().regex(/^0x[0-9a-f]{40}$/), label: z.string() })).max(MAX_WALLETS) });

/** Une adresse 0x par ligne, avec un nom si on veut, ou l'export JSON d'Axiom. */
export function parseWallets(text: string): Tracked[] {
  let rows: [string, string][];
  const t = text.trim();
  if (t.startsWith("[")) {
    let raw: unknown;
    try { raw = JSON.parse(t); } catch { throw new Error("Ce texte ressemble à un export, mais il est coupé ou abîmé. Recopie-le en entier."); }
    rows = z.array(z.record(z.string(), z.unknown())).parse(raw).map((r) => [String(r.trackedWalletAddress ?? r.address ?? ""), String(r.name ?? r.label ?? "")]);
  } else {
    rows = t.split("\n").flatMap((line): [string, string][] => {
      const found = line.match(/0x[0-9a-fA-F]+/g) ?? [];
      if (!found.length) { if (line.trim()) throw new Error(`Pas d'adresse 0x dans cette ligne : « ${line.trim().slice(0, 50)} »`); return []; }
      return found.map((a) => [a, found.length === 1 ? line.replace(a, "") : ""]);
    });
  }
  const out = new Map<string, Tracked>();
  for (const [a, name] of rows) {
    if (t.startsWith("[") && !a.startsWith("0x")) continue; // wallets Solana du même export
    if (!/^0x[0-9a-fA-F]{40}$/.test(a)) throw new Error(`Adresse invalide : ${a.slice(0, 50)}. Elle doit faire 42 caractères et commencer par 0x.`);
    const address = a.toLowerCase(), label = name.replace(/[\s,;:|"'\t-]+/g, " ").trim().slice(0, 30);
    if (!out.has(address)) out.set(address, { address, label: label || address.slice(0, 6) });
  }
  if (t && !out.size) throw new Error("Aucune adresse 0x trouvée. Les wallets Solana ne marchent pas sur ce réseau.");
  if (out.size > MAX_WALLETS) throw new Error(`${out.size} wallets, c'est trop. Le maximum est ${MAX_WALLETS}.`);
  return [...out.values()];
}

export interface ChainBotOptions { base: Config; dir?: string; rpcUrl?: string; narrative: Deps["narrative"]; send?: (text: string) => void }

export class ChainBot {
  readonly chain: EvmChain;
  readonly engine: Engine;
  private cfg: Config;
  private store: Store;
  private board: Board;
  private charts: Charts;
  private watcher: EvmWatcher;
  private path: string;
  private history: History;
  private refused: Refused;
  private scan: (text: string) => Promise<Report>;
  private narrativeOn: boolean;
  private okAt = 0;
  private problem: string | null = null;

  constructor(chain: EvmChain, o: ChainBotOptions) {
    this.chain = chain;
    const dir = o.dir ?? join("data", chain.id);
    this.store = new Store(dir);
    this.board = new Board(this.store.journalPath);
    this.path = join(dir, "wallets.json");
    this.narrativeOn = !!o.narrative;
    // Les champs « Sol » contiennent ici des montants dans la monnaie du réseau.
    this.cfg = {
      ...o.base, wallets: [], startingBalanceSol: chain.start,
      exit: structuredClone(o.base.exit), entry: { ...o.base.entry, positionSol: chain.position }, risk: { maxDailyLossSol: chain.dailyLoss }, costs: { ...o.base.costs, networkFeeSol: chain.fee },
    };
    const log = (text: string) => { console.log(`${new Date().toISOString()} [${chain.name}] ${text}`); this.board.log(text); };
    this.log = log;
    const market = new EvmMarket(chain);
    this.watcher = new EvmWatcher(new EvmRpc(o.rpcUrl || chain.rpc, `Réseau ${chain.name}`), chain);
    this.charts = new Charts(log, { dex: chain.dex, gecko: chain.gecko });
    this.refused = new Refused(join(dir, "refused.json"), dexQuotes(chain.dex), log);
    // En pause au départ : le bot observe, et ne trade qu'après le clic sur « Activer les trades auto ».
    const state = this.store.load() ?? { ...newState(chain.start, Date.now()), paused: true };
    this.engine = new Engine(this.cfg, state, {
      getPairs: (m) => market.getPairs(m), checkSafety: (m, p) => market.check(m, p, this.cfg.safety),
      askCopies: async (m, p) => askCopies(m, p, await gather(dexSearches(p, chain.dex)), this.cfg.questions, this.cfg.safety.minLiquidityUsd), narrative: o.narrative,
      quoteBuy: (m, s) => market.buy(m, s), quoteSell: (m, r) => market.sell(m, r),
      save: (s) => this.store.save(s), journal: (e) => { this.store.journal(e); this.board.journal(e); this.refused.note(e); }, weakWallets: () => this.board.weak(this.cfg.wallets),
      notify: (text) => { log(text); o.send?.(`${chain.name}\n${text}`); }, log, now: Date.now, unit: chain.unit,
    });
    this.history = new History(join(dir, "ca.json"), log);
    const cfg = this.cfg;
    this.scan = createEvmScanner({
      chain, market, safety: this.cfg.safety, get stopLossPct() { return cfg.exit.stopLossPct; }, results: () => this.board.results(),
      buyers: (ca) => { const names = new Map(this.cfg.wallets.map((w) => [w.address, w.label])); return (this.engine.state.signals[ca] ?? []).map((s) => names.get(s.wallet) ?? s.wallet.slice(0, 6)); },
    });
    this.loadWallets();
  }
  private log: (text: string) => void;

  private loadWallets() {
    if (!existsSync(this.path)) return;
    try {
      const s = Saved.parse(JSON.parse(readFileSync(this.path, "utf8")));
      this.use(s.wallets, s.minWallets);
    } catch {
      renameSync(this.path, `${this.path}.abime-${Date.now()}`);
      this.engine.setPaused(true);
      this.log("La liste de wallets était illisible, je l'ai mise de côté. Remets-la sur la page.");
    }
  }
  private use(wallets: Tracked[], minWallets: number) {
    this.cfg.wallets = wallets;
    this.cfg.entry.minWallets = Math.max(1, Math.min(minWallets, wallets.length || 1));
    this.engine.relabel();
  }

  setWallets(body: string) {
    const q = z.object({ text: z.string(), minWallets: z.coerce.number().int().min(1).max(MAX_WALLETS) }).safeParse(JSON.parse(body));
    if (!q.success) throw new Error("Le nombre de wallets d'accord doit être un nombre entier, au moins 1.");
    const wallets = parseWallets(q.data.text);
    if (wallets.length && q.data.minWallets > wallets.length) throw new Error(`Tu demandes ${q.data.minWallets} wallets d'accord, mais la liste en contient ${wallets.length}.`);
    writeFileSync(this.path + ".tmp", JSON.stringify({ minWallets: q.data.minWallets, wallets }, null, 2));
    renameSync(this.path + ".tmp", this.path);
    this.use(wallets, q.data.minWallets);
    if (!wallets.length) this.engine.setPaused(true);
    this.log(wallets.length ? `${wallets.length} wallets enregistrés` : "Liste de wallets vidée");
    return { count: wallets.length };
  }
  /** Vérifie une CA et la garde dans l'historique de ce réseau. */
  async check(text: string) { const r = await this.scan(text); this.history.add(r); return r; }
  activate() {
    if (!this.cfg.wallets.length) throw new Error("Ajoute d'abord ta liste de wallets.");
    this.engine.setPaused(false);
    this.log("Trades auto activés, argent fictif");
    return {};
  }
  act(a: Action) {
    if (a === "pause") { this.engine.setPaused(true); this.log("Trades auto arrêtés"); }
    if (a === "resume") this.activate();
    if (a === "panic") void this.engine.panic().catch((e) => this.log((e as Error).message));
  }

  async readWallets() {
    if (!this.cfg.wallets.length) return;
    try {
      const { state } = this.engine, labels = new Map(this.cfg.wallets.map((w) => [w.address, w.label]));
      await this.watcher.poll([...labels.keys()], state.cursors, (t) => {
        this.board.trade(t); this.charts.mark(t.mint, t.at, t.side, labels.get(t.wallet) ?? "");
        void this.engine.onTrade(t).catch((e) => this.log(`Analyse : ${(e as Error).message}`));
      });
      this.okAt = Date.now(); this.problem = null;
    } catch (e) {
      const why = (e as Error).message.split("\n")[0]!;
      if (!this.problem) this.log(`Lecture des wallets : ${why}. Je réessaie.`);
      this.problem = why;
    }
  }

  /** Vrai si ce réseau sert : une liste de wallets ou une position. */
  get active() { return this.cfg.wallets.length > 0 || Object.keys(this.engine.state.positions).length > 0; }

  /** Boucles à faire tourner tant que le bot est ouvert. */
  loops(): [string, number, () => Promise<void>][] {
    const drawn = () => this.board.chartMints(this.engine, this.charts);
    return [
      ["Wallets", this.chain.pollSeconds, () => this.readWallets()], ["Positions", 5, () => this.engine.tick()],
      ["Prix des charts", 6, () => this.charts.prices(drawn())], ["Historique des charts", 3, () => this.charts.history(drawn())],
      ["Suivi des refus", 20, () => this.refused.tick()],
    ];
  }
  /** Partie de ce réseau dans le bilan du soir. */
  evening(p: Period) { return { name: this.chain.name, text: dayText(dayData(this.engine, this.cfg, this.board, this.refused, this.chain.unit, p), p) }; }
  async close() { await this.engine.close(); this.store.save(this.engine.state); }

  snapshot() {
    return {
      ...this.board.snapshot(this.engine, this.cfg, false, Date.now() - this.okAt < 60_000, this.narrativeOn, this.charts, undefined, undefined, this.history.list, undefined, this.refused), missing: [],
      chain: { id: this.chain.id, name: this.chain.name, unit: this.chain.unit },
      evm: { wallets: this.cfg.wallets, problem: this.problem, suggested: SUGGESTED[this.chain.id] ?? [] },
    };
  }
}
