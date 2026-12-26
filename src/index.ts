import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ChainBot } from "./chainbot.ts";
import { Charts } from "./charts.ts";
import { loadConfig, loadEnv } from "./config.ts";
import { Daily, dayData, dayMessage, dayText } from "./daily.ts";
import { readEvery, TrackedList } from "./tracked.ts";
import { Engine } from "./engine.ts";
import { CHAINS } from "./evm.ts";
import { NotFoundError } from "./evmscan.ts";
import { Flow } from "./flow.ts";
import { History } from "./history.ts";
import { sleep } from "./http.ts";
import { LiveFeed } from "./live.ts";
import { getPairs, Jupiter } from "./market.ts";
import { createNarrative } from "./narrative.ts";
import { isAuto, loadReal, notReady, REAL_DIR, stopAuto } from "./real.ts";
import { dexQuotes, Refused } from "./refused.ts";
import { getRug, rugProblems, rugText } from "./rugcheck.ts";
import { evaluateSafety, getSafetyFacts } from "./safety.ts";
import { askCopies, dexSearches, gather } from "./questions.ts";
import { asText, createScanner, age, searchJupiter } from "./scan.ts";
import { Rpc, WalletWatcher } from "./solana.ts";
import type { WalletTrade } from "./types.ts";
import { newState, Store } from "./store.ts";
import { RealSetup } from "./switch.ts";
import { Phone, type Command } from "./telegram.ts";
import { Trader } from "./trader.ts";
import { Board, PAGE, serve, setFunds } from "./web.ts";

let board: Board | null = null;
const log = (text: string) => { console.log(`${new Date().toISOString()} ${text}`); board?.log(text); };

async function main() {
  const env = loadEnv(), base = loadConfig();
  // Argent réel seulement avec cette option ET une activation faite à la main (setup-real.ts).
  const real = process.argv.includes("--real") ? loadReal() : null;
  // Le passage automatique attend une bonne simulation, même si on lance le mode réel à la main.
  const waiting = real && isAuto() ? notReady(new Board(join("data", "trades.jsonl")).history()) : [];
  if (waiting.length) throw new Error(`Le passage automatique en argent réel attend encore : ${waiting.join(" ; ")}. Lance la simulation.`);
  // Le moteur change sa copie quand on règle la mise ou le stop loss sur la page.
  const tracked = new TrackedList(base);
  const cfg = structuredClone(!real ? base : {
    ...base,
    entry: { ...base.entry, positionSol: real.limits.positionSol, maxPositions: real.limits.maxPositions },
    risk: { maxDailyLossSol: real.limits.maxDailyLossSol },
  });
  const store = new Store(real ? REAL_DIR : "data");
  const unlock = store.lock();
  process.on("exit", unlock);
  const screen = board = new Board(store.journalPath);

  if (real) screen.past = new Board(join("data", "trades.jsonl")).history();
  const refused = new Refused(join(real ? REAL_DIR : "data", "refused.json"), dexQuotes("solana"), log);
  const daily = new Daily(join(real ? REAL_DIR : "data", "daily.json"), cfg.dailyReportHour);
  const rpc = new Rpc(env.rpcUrl), jupiter = new Jupiter(env.jupiterKey);
  const phone = new Phone("telegram.json", env.telegram, log);
  const notify = (text: string) => { log(text); void phone.send(text); };
  const trader = real ? new Trader(rpc, jupiter, real.wallet, { maxBuySol: real.limits.positionSol }) : null;
  const balance = trader ? await trader.solBalance() : cfg.startingBalanceSol;
  if (real && balance > real.limits.maxWalletSol) throw new Error(`Le wallet du bot contient ${balance.toFixed(3)} SOL, plus que la limite de ${real.limits.maxWalletSol} SOL. Retire l'excédent dans Phantom.`);
  const saved = store.load(), state = saved ?? newState(balance, Date.now());
  // Premier démarrage réel : on garde le stop loss et les take profit testés en simulation, pas la mise.
  const tested = real && !saved ? new Store("data").load()?.money : undefined;
  if (tested?.auto === false) state.money = { ...tested, stake: cfg.entry.positionSol, dailyLoss: cfg.risk.maxDailyLossSol };
  const narrative = env.anthropicKey ? createNarrative(env.anthropicKey, cfg.narrative) : null;
  const engine = new Engine(cfg, state, {
    getPairs,
    checkSafety: async (mint, pairs) => evaluateSafety(await getSafetyFacts(rpc, mint, pairs), cfg.safety),
    askRug: async (mint) => { const r = await getRug(mint); return { problems: rugProblems(r, cfg.rugcheck), text: rugText(r) }; },
    askCopies: async (mint, pair) => askCopies(mint, pair, await gather([searchJupiter(jupiter, pair.symbol, mint), ...dexSearches(pair, "solana")]), cfg.questions, cfg.safety.minLiquidityUsd),
    narrative,
    quoteBuy: (m, s) => jupiter.buy(m, s),
    quoteSell: (m, r) => jupiter.sell(m, r),
    save: (s) => store.save(s), journal: (e) => { store.journal(e); screen.journal(e); refused.note(e); }, weakWallets: () => screen.weak(cfg.wallets),
    notify, log, now: Date.now,
    ...(trader && real ? { live: {
      reserveSol: real.limits.reserveSol,
      buy: (m, s) => trader.buy(m, s), sell: (m, r, f) => trader.sell(m, r, f),
      balance: (m) => trader.balance(m), solBalance: () => trader.solBalance(),
    } } : {}),
  });
  rpc.onHealth = (h, lasted) => {
    const open = Object.keys(state.positions).length;
    const danger = real ? ` ⚠️ ARGENT RÉEL : le bot ne peut plus vendre, même au stop loss.${open ? ` ${open} trade(s) ouvert(s) : vends toi-même depuis Axiom ou Phantom.` : " Aucun trade n'est ouvert."}` : " Ton argent fictif et tes trades sont gardés.";
    if (h === "ok") notify(`✅ La connexion à Solana est revenue après ${age(lasted / 60_000)}. Le bot reprend.`);
    else notify(h === "quota" ? `⛔ Crédits Helius épuisés : le bot ne voit plus tes wallets et n'achète plus. Il reprendra tout seul quand tes crédits seront remis à zéro.${danger}`
      : `⚠️ Solana ne répond plus depuis 5 minutes : le bot ne voit plus tes wallets et n'achète plus. Vérifie ta connexion et ta clé Helius.${danger}`);
  };
  await engine.recover();
  // Les autres réseaux n'existent qu'en simulation : la page argent réel reste celle de Solana.
  const others = real ? [] : CHAINS.map((c) => new ChainBot(c, { base, rpcUrl: env.rpcOf(c.rpcEnv), narrative, send: (text) => void phone.send(text) }));
  const chains = [{ id: "solana", name: "Solana", unit: "SOL" }, ...others.map((o) => ({ id: o.chain.id, name: o.chain.name, unit: o.chain.unit }))];
  const other = (id: string) => others.find((o) => o.chain.id === id);
  const chosen = (id: string) => { const o = other(id); if (!o) throw new Error("Réseau inconnu."); return o; };

  let stopping = false, exitCode = 0;
  // Le lanceur Windows relance le bot dans l'autre mode quand il voit ces codes.
  const SWITCH = { real: 42, simulation: 43 };
  const setup = real ? undefined : new RealSetup({ rpc, get tracked() { return cfg.wallets.map((w) => w.address); }, entries: () => screen.history() });
  const changeMode = async (to: "real" | "simulation") => {
    if (to === "real" && !setup?.status.active) throw new Error("Active d'abord le mode réel.");
    if (to === "simulation" && (Object.keys(state.positions).length || Object.keys(state.pendingBuys ?? {}).length)) throw new Error("Il reste des positions ouvertes. Clique sur « Tout vendre » et attends que ce soit fini.");
    if (process.env.BOT_SWITCH !== "1") throw new Error(`Ferme la fenêtre du bot, puis lance ${to === "real" ? "« 2 Demarrer en ARGENT REEL »" : "« 1 Demarrer le bot »"}.`);
    if (to === "real" && setup?.blockers().length) throw new Error(`Il manque encore : ${setup.blockers().join(" ; ")}.`);
    if (to === "simulation") stopAuto(); // sinon il repartirait tout de suite en réel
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
    log(engine.status());
    void phone.send([engine.status(), ...others.filter((o) => c === "status" && o.active).map((o) => `${o.chain.name}\n${o.engine.status()}`)].join("\n\n"));
  };
  const labelOf = (address: string) => cfg.wallets.find((w) => w.address === address)?.label ?? address.slice(0, 4);
  const history = new History(join(real ? REAL_DIR : "data", "ca.json"), log);
  const scan = createScanner({
    jupiter, rpc, safety: cfg.safety, get stopLossPct() { return cfg.exit.stopLossPct; }, results: () => screen.results(), trading: () => Object.keys(state.positions).length > 0,
    rug: async (mint) => { const r = await getRug(mint); return { ...r, refused: rugProblems(r, cfg.rugcheck).length > 0 }; },
    buyers: (mint) => (state.signals[mint] ?? []).map((s) => labelOf(s.wallet)),
  });
  const check = async (text: string) => { const r = await scan(text); history.add(r); return r; };
  /** Une adresse 0x ne dit pas son réseau : on essaie chacun. */
  const checkAny = async (ca: string) => {
    if (!ca.startsWith("0x")) return check(ca);
    for (const o of others) try { return await o.check(ca); } catch (e) { if (!(e instanceof NotFoundError)) throw e; }
    throw new Error(others.length ? "Aucun token trouvé à cette adresse sur Ethereum ni sur Robinhood." : "Les tokens Ethereum et Robinhood se vérifient seulement quand le bot est en simulation.");
  };
  void phone.run({
    command: onCommand, ca: async (ca) => asText(await checkAny(ca)), stopped: () => stopping,
    cancelReal: async () => {
      if (!setup?.status.auto) return "Aucun passage automatique en argent réel n'est prévu.";
      const key = (await setup.stopAuto()).active;
      return `Passage automatique annulé. Le bot reste en simulation.${key ? "" : " La clé du wallet a été effacée de l'ordinateur."}`;
    },
  });
  notify(`${engine.status()}\n${cfg.wallets.length} wallets suivis. ${real ? `ARGENT RÉEL, wallet ${real.wallet.address}` : "Aucun argent réel n'est engagé."}`);

  const loop = async (name: string, seconds: number, run: () => Promise<void>) => {
    while (!stopping) {
      try { await run(); } catch (e) { log(`${name} : ${(e as Error).message}`); }
      await sleep(seconds * 1000);
    }
  };
  const watcher = new WalletWatcher(rpc, cfg.entry.windowMinutes * 60_000);
  const held = () => new Set([...Object.values(state.positions), ...Object.values(state.pendingBuys ?? {})].flatMap((p) => p.buyers));
  const wake = new Map<string, () => void>();
  const isTracked = (address: string) => cfg.wallets.some((w) => w.address === address);
  const seen = (address: string) => (t: WalletTrade) => {
    if (!isTracked(address)) return; // enlevé pendant la lecture
    screen.trade(t); charts.mark(t.mint, t.at, t.side, labelOf(address));
    void engine.onTrade(t).catch((e) => log(`Analyse : ${(e as Error).message}`));
  };
  const live = new LiveFeed(env.rpcUrl, cfg.wallets.map((w) => w.address), (w, signature, spam) => {
    if (spam) watcher.skip(w, signature);
    else void watcher.read(w, signature, seen(w)).catch((e) => { if (rpc.health === "ok") log(`Wallet ${labelOf(w)} : ${(e as Error).message}`); });
  });
  live.onDown = () => { for (const run of wake.values()) run(); };
  const flooded = new Set<string>();
  live.onFlood = (w) => {
    if (!flooded.has(w)) notify(`⚠️ Le wallet ${labelOf(w)} reçoit des milliers de fausses transactions. Pour économiser tes crédits Helius, le bot le lit une fois par minute au lieu de le suivre en direct, et peut rater ses trades. Tu peux l'enlever depuis la page.`);
    flooded.add(w);
    wake.get(w)?.(); // la lecture chaque minute commence tout de suite
  };
  live.start();
  const flow = new Flow(rpc, log);
  const charts = new Charts(log), drawn = () => screen.chartMints(engine, charts);
  // Un port par mode : la simulation et le réel ne peuvent pas être confondus.
  const web = serve(real ? 4174 : 4173, (id) => ({ ...(other(id)?.snapshot() ?? { ...screen.snapshot(engine, cfg, !!real, live.connected, !!env.anthropicKey, charts, real?.wallet.address, flow, history.list, setup?.status, refused), chain: chains[0], evm: null }), chains, phone: phone.status, rpc: rpc.health }), (a, id) => {
    if (id !== "solana") return other(id)?.act(a);
    if (a === "follow") return flow.resume();
    if (a === "unfollow") return flow.stop();
    log(`Demande depuis le tableau de bord : ${{ pause: "pause", resume: "reprise", panic: "tout vendre" }[a]}`);
    void (a === "panic" ? engine.panic() : onCommand(a)).catch((e) => log((e as Error).message));
  }, log, {
    "wallet-add": async (text) => tracked.add(text, rpc, real?.wallet.address ?? setup?.status.address ?? undefined),
    "wallet-remove": async (address) => tracked.remove(address, held()),
    "wallet-agree": async (text) => tracked.agree(text),
    "chain-wallets": async (text, id) => chosen(id).setWallets(text),
    "chain-on": async (_text, id) => chosen(id).activate(),
    "phone-on": (token) => phone.connect(token), "phone-off": () => phone.disconnect(),
    money: async (text, id) => setFunds(id === "solana" ? engine : chosen(id).engine, text),
    ...(real ? { deposit: async () => {
      const found = await engine.findDeposit(), max = real.limits.maxWalletSol;
      return { found, warning: engine.state.cashSol > max ? `Attention : ce wallet dépasse la limite de ${max} SOL. Au prochain démarrage, le bot refusera de se lancer tant que l'excédent n'est pas retiré.` : null };
    } } : {}),
    check: async (text, id) => {
      if (id !== "solana") return chosen(id).check(text);
      const r = await check(text); flow.start(r.mint, r.name, r.creator); return r; },
    ...(setup ? {
      "real-look": (secret: string) => setup.look(secret), "real-on": (form: string) => setup.activate(form), "real-off": () => setup.remove(), "auto-off": () => setup.stopAuto(),
      "go-real": () => changeMode("real"),
    } : { "go-simulation": () => changeMode("simulation") }),
  });

  const following = new Set<string>();
  const follow = async (address: string) => {
    if (following.has(address)) return;
    following.add(address);
    while (!stopping && isTracked(address)) {
      try { await watcher.poll(address, state.cursors, seen(address)); }
      catch (e) { if (rpc.health === "ok") log(`Wallet ${labelOf(address)} : ${(e as Error).message}`); } // sinon la panne est déjà annoncée
      // En direct, une lecture de temps en temps suffit comme filet de sécurité. Sinon on interroge en boucle.
      const seconds = live.muted(address) ? 60 : readEvery(cfg.wallets.length, live.connected, cfg.pollSeconds);
      await Promise.race([sleep(seconds * 1000), new Promise<void>((r) => wake.set(address, r))]);
      wake.delete(address);
    }
    following.delete(address);
    if (!stopping) delete state.cursors[address]; // rajouté plus tard, il repartira de ce moment-là
  };
  tracked.onChange = () => {
    cfg.wallets = base.wallets; cfg.entry.minWallets = base.entry.minWallets;
    engine.relabel();
    live.watch(cfg.wallets.map((w) => w.address));
    for (const [address, run] of wake) if (!isTracked(address)) run();
    for (const w of cfg.wallets) void follow(w.address);
    log(`${cfg.wallets.length} wallets suivis, ${cfg.entry.minWallets} d'accord pour acheter`);
  };

  const retired = await tracked.retire(held()).catch((e): string[] => { log(`Retrait de wallets : ${(e as Error).message}`); return []; });
  if (retired.length) notify(`Wallets enlevés de ta liste, car ils vidaient tes crédits Helius : ${retired.join(", ")}.`);

  await Promise.all([
    loop("Positions", 3, () => engine.tick()),
    loop("Prix des charts", 5, () => charts.prices(drawn())),
    loop("Historique des charts", 2, () => charts.history(drawn())),
    loop("Suivi des refus", 20, () => refused.tick()),
    loop("Bilan du soir", 30, async () => {
      const p = daily.due(Date.now());
      if (!p) return;
      const solana = { name: "Solana", text: dayText(dayData(engine, cfg, screen, refused, "SOL", p), p) };
      const text = dayMessage([solana, ...others.filter((o) => o.active).map((o) => o.evening(p))], p, !!real);
      if (!await phone.send(text)) return; // Telegram en panne : nouvel essai dans 30 secondes
      daily.done(p.to);
      log(text.replace(/\n+/g, " · "));
    }),
    loop("Transactions en direct", 5, () => flow.tick()),
    ...(real ? [loop("Dépôts", 30, async () => { await engine.findDeposit().catch(() => {}); })] : []), // un trade en cours : on regarde plus tard
    ...(setup ? [loop("Passage automatique en argent réel", 15, async () => {
      const before = setup.status.switchAt, due = await setup.due(Date.now());
      if (!before && setup.status.switchAt) notify("La simulation est bonne. Passage en ARGENT RÉEL dans 2 minutes. Pour l'empêcher, clique sur « Annuler » sur la page Solana, ou envoie /annuler depuis Telegram.");
      if (!due) return;
      try { await changeMode("real"); notify("Le bot passe en ARGENT RÉEL sur Solana."); }
      catch (e) { setup.status.autoProblem = (e as Error).message; }
    })] : []),
    loop("Arrêt d'urgence", 1, async () => {
      if (store.takeStopFile()) await onCommand("panic");
    }),
    (async () => { while (!stopping) await sleep(500); live.stop(); web.close(); web.closeAllConnections(); await engine.close(); await Promise.all(others.map((o) => o.close())); store.save(state); process.exit(exitCode); })(),
    // Chaque wallet a sa boucle : un wallet en erreur ne bloque pas les autres.
    ...cfg.wallets.map((w) => follow(w.address)),
    ...others.flatMap((o) => o.loops().map(([name, seconds, run]) => loop(`${o.chain.name}, ${name}`, seconds, run))),
  ]);
}

// « --verifier » : tous les fichiers viennent d'être chargés, rien n'est lancé. S'il en manque un, Node s'est arrêté en erreur avant cette ligne.
if (process.argv.includes("--verifier")) { readFileSync(PAGE); process.exit(0); }
main().catch((e) => { console.error((e as Error).message); process.exit(1); });
