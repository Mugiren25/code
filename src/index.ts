import { join } from "node:path";
import { ChainBot } from "./chainbot.ts";
import { Charts } from "./charts.ts";
import { loadConfig, loadEnv } from "./config.ts";
import { Engine } from "./engine.ts";
import { CHAINS } from "./evm.ts";
import { Flow } from "./flow.ts";
import { History } from "./history.ts";
import { sleep } from "./http.ts";
import { LiveFeed } from "./live.ts";
import { getPairs, Jupiter } from "./market.ts";
import { createNarrative } from "./narrative.ts";
import { loadReal, REAL_DIR } from "./real.ts";
import { evaluateSafety, getSafetyFacts } from "./safety.ts";
import { asText, createScanner } from "./scan.ts";
import { Rpc, WalletWatcher } from "./solana.ts";
import { newState, Store } from "./store.ts";
import { RealSetup } from "./switch.ts";
import { Telegram, type Command } from "./telegram.ts";
import { Trader } from "./trader.ts";
import { Board, serve, setFunds } from "./web.ts";

let board: Board | null = null;
const log = (text: string) => { console.log(`${new Date().toISOString()} ${text}`); board?.log(text); };

async function main() {
  const env = loadEnv(), base = loadConfig();
  // Argent réel seulement avec cette option ET une activation faite à la main (setup-real.ts).
  const real = process.argv.includes("--real") ? loadReal() : null;
  const cfg = !real ? base : {
    ...base,
    entry: { ...base.entry, positionSol: real.limits.positionSol, maxPositions: real.limits.maxPositions },
    risk: { maxDailyLossSol: real.limits.maxDailyLossSol },
  };
  const store = new Store(real ? REAL_DIR : "data");
  const unlock = store.lock();
  process.on("exit", unlock);
  const screen = board = new Board(store.journalPath);

  const rpc = new Rpc(env.rpcUrl), jupiter = new Jupiter(env.jupiterKey);
  const telegram = env.telegram ? new Telegram(env.telegram) : null;
  const notify = (text: string) => { log(text); void telegram?.send(text); };
  const trader = real ? new Trader(rpc, jupiter, real.wallet, { maxBuySol: real.limits.positionSol }) : null;
  const balance = trader ? await trader.solBalance() : cfg.startingBalanceSol;
  if (real && balance > real.limits.maxWalletSol) throw new Error(`Le wallet du bot contient ${balance.toFixed(3)} SOL, plus que la limite de ${real.limits.maxWalletSol} SOL. Retire l'excédent dans Phantom.`);
  const state = store.load() ?? newState(balance, Date.now());
  const narrative = env.anthropicKey ? createNarrative(env.anthropicKey, cfg.narrative) : null;
  const engine = new Engine(cfg, state, {
    getPairs,
    checkSafety: async (mint, pairs) => evaluateSafety(await getSafetyFacts(rpc, mint, pairs), cfg.safety),
    narrative,
    quoteBuy: (m, s) => jupiter.buy(m, s),
    quoteSell: (m, r) => jupiter.sell(m, r),
    save: (s) => store.save(s), journal: (e) => { store.journal(e); screen.journal(e); },
    notify, log, now: Date.now,
    ...(trader && real ? { live: {
      reserveSol: real.limits.reserveSol,
      buy: (m, s) => trader.buy(m, s), sell: (m, r, f) => trader.sell(m, r, f),
      balance: (m) => trader.balance(m), solBalance: () => trader.solBalance(),
    } } : {}),
  });
  await engine.recover();
  // Les autres réseaux n'existent qu'en simulation : la page argent réel reste celle de Solana.
  const others = real ? [] : CHAINS.map((c) => new ChainBot(c, { base: cfg, rpcUrl: env.rpcOf(c.rpcEnv), narrative, send: (text) => void telegram?.send(text) }));
  const chains = [{ id: "solana", name: "Solana", unit: "SOL" }, ...others.map((o) => ({ id: o.chain.id, name: o.chain.name, unit: o.chain.unit }))];
  const other = (id: string) => others.find((o) => o.chain.id === id);
  const chosen = (id: string) => { const o = other(id); if (!o) throw new Error("Réseau inconnu."); return o; };

  let stopping = false, exitCode = 0;
  // Le lanceur Windows relance le bot dans l'autre mode quand il voit ces codes.
  const SWITCH = { real: 42, simulation: 43 };
  const setup = real ? undefined : new RealSetup({ rpc, tracked: cfg.wallets.map((w) => w.address), entries: () => screen.history() });
  const changeMode = async (to: "real" | "simulation") => {
    if (to === "real" && !setup?.status.active) throw new Error("Active d'abord le mode réel.");
    if (to === "simulation" && (Object.keys(state.positions).length || Object.keys(state.pendingBuys ?? {}).length)) throw new Error("Il reste des positions ouvertes. Clique sur « Tout vendre » et attends que ce soit fini.");
    if (process.env.BOT_SWITCH !== "1") throw new Error(`Ferme la fenêtre du bot, puis lance ${to === "real" ? "« 2 Demarrer en ARGENT REEL »" : "« 1 Demarrer le bot »"}.`);
    log(to === "real" ? "Passage en ARGENT RÉEL demandé depuis la page" : "Retour en simulation demandé depuis la page");
    exitCode = SWITCH[to]; stopping = true;
    return {};
  };
  const stop = () => { if (stopping) process.exit(1); stopping = true; log("Arrêt en cours..."); };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  process.on("SIGHUP", stop); // fenêtre fermée sous Windows

  const onCommand = async (c: Command) => {
    if (c === "panic") { await Promise.all([engine, ...others.map((o) => o.engine)].map((e) => e.panic())); return; }
    if (c !== "status") engine.setPaused(c === "pause");
    notify(engine.status());
  };
  const labels = new Map(cfg.wallets.map((w) => [w.address, w.label]));
  const history = new History(join(real ? REAL_DIR : "data", "ca.json"), log);
  const scan = createScanner({
    jupiter, rpc, safety: cfg.safety, stopLossPct: cfg.exit.stopLossPct, results: () => screen.results(), trading: () => Object.keys(state.positions).length > 0,
    buyers: (mint) => (state.signals[mint] ?? []).map((s) => labels.get(s.wallet) ?? s.wallet.slice(0, 4)),
  });
  const check = async (text: string) => { const r = await scan(text); history.add(r); return r; };
  void telegram?.listen(onCommand, async (ca) => telegram.send(await check(ca).then(asText, (e) => (e as Error).message)), () => stopping);
  notify(`${engine.status()}\n${cfg.wallets.length} wallets suivis. ${real ? `ARGENT RÉEL, wallet ${real.wallet.address}` : "Aucun argent réel n'est engagé."}`);

  const loop = async (name: string, seconds: number, run: () => Promise<void>) => {
    while (!stopping) {
      try { await run(); } catch (e) { log(`${name} : ${(e as Error).message}`); }
      await sleep(seconds * 1000);
    }
  };
  const watcher = new WalletWatcher(rpc, cfg.entry.windowMinutes * 60_000);
  const woken = new Set<string>();
  const wake = new Map<string, () => void>();
  const active = new Set<string>();
  const live = new LiveFeed(env.rpcUrl, cfg.wallets.map((w) => w.address), (w) => { active.add(w); wake.get(w)?.(); });
  live.start();
  const flow = new Flow(rpc, log);
  const charts = new Charts(log), drawn = () => screen.chartMints(engine, charts);
  // Un port par mode : la simulation et le réel ne peuvent pas être confondus.
  const web = serve(real ? 4174 : 4173, (id) => ({ ...(other(id)?.snapshot() ?? { ...screen.snapshot(engine, cfg, !!real, live.connected, !!env.anthropicKey, charts, real?.wallet.address, flow, history.list, setup?.status), chain: chains[0], evm: null }), chains }), (a, id) => {
    if (id !== "solana") return other(id)?.act(a);
    if (a === "follow") return flow.resume();
    if (a === "unfollow") return flow.stop();
    log(`Demande depuis le tableau de bord : ${{ pause: "pause", resume: "reprise", panic: "tout vendre" }[a]}`);
    void (a === "panic" ? engine.panic() : onCommand(a)).catch((e) => log((e as Error).message));
  }, log, {
    "chain-wallets": async (text, id) => chosen(id).setWallets(text),
    "chain-on": async (_text, id) => chosen(id).activate(),
    money: async (text, id) => setFunds(id === "solana" ? engine : chosen(id).engine, text),
    ...(real ? { deposit: async () => {
      const found = await engine.findDeposit(), max = real.limits.maxWalletSol;
      return { found, warning: engine.state.cashSol > max ? `Attention : ce wallet dépasse la limite de ${max} SOL. Au prochain démarrage, le bot refusera de se lancer tant que l'excédent n'est pas retiré.` : null };
    } } : {}),
    check: async (text) => { const r = await check(text); flow.start(r.mint, r.name, r.creator); return r; },
    ...(setup ? {
      "real-look": (secret: string) => setup.look(secret), "real-on": (form: string) => setup.activate(form), "real-off": () => setup.remove(),
      "go-real": () => changeMode("real"),
    } : { "go-simulation": () => changeMode("simulation") }),
  });

  const follow = async (address: string, label: string) => {
    while (!stopping) {
      active.delete(address);
      const before = state.cursors[address];
      try {
        await watcher.poll(address, state.cursors, (t) => {
          screen.trade(t); charts.mark(t.mint, t.at, t.side, label);
          void engine.onTrade(t).catch((e) => log(`Analyse : ${(e as Error).message}`));
        });
      } catch (e) { log(`Wallet ${label} : ${(e as Error).message}`); }
      if (active.has(address)) { await sleep(1000); continue; }
      // En direct, une lecture par minute suffit comme filet de sécurité. Sinon on interroge en boucle.
      // Juste après un signal sans nouvelle transaction visible, le RPC est en retard : on relit vite.
      const seconds = woken.delete(address) && state.cursors[address] === before ? 2 : live.connected ? 60 : cfg.pollSeconds;
      await Promise.race([sleep(seconds * 1000), new Promise<void>((r) => wake.set(address, () => { woken.add(address); r(); }))]);
      wake.delete(address);
    }
  };

  await Promise.all([
    loop("Positions", 3, () => engine.tick()),
    loop("Prix des charts", 5, () => charts.prices(drawn())),
    loop("Historique des charts", 2, () => charts.history(drawn())),
    loop("Transactions en direct", 5, () => flow.tick()),
    loop("Arrêt d'urgence", 1, async () => {
      if (store.takeStopFile()) await onCommand("panic");
    }),
    (async () => { while (!stopping) await sleep(500); live.stop(); web.close(); web.closeAllConnections(); await engine.close(); await Promise.all(others.map((o) => o.close())); store.save(state); process.exit(exitCode); })(),
    // Chaque wallet a sa boucle : un wallet en erreur ne bloque pas les autres.
    ...cfg.wallets.map((w) => follow(w.address, w.label)),
    ...others.flatMap((o) => o.loops().map(([name, seconds, run]) => loop(`${o.chain.name}, ${name}`, seconds, run))),
  ]);
}

main().catch((e) => { console.error((e as Error).message); process.exit(1); });
