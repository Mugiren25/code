import assert from "node:assert/strict";
import { test } from "node:test";
import { ConfigSchema } from "../src/config.ts";
import { Engine, type Deps } from "../src/engine.ts";
import { NoRouteError } from "../src/market.ts";
import { newState } from "../src/store.ts";
import type { Pair } from "../src/types.ts";

const A = "A".repeat(40), B = "B".repeat(40), M = "M".repeat(40);
const PAIR: Pair = { address: "P", name: "Chat", symbol: "CHAT", liquidityUsd: 5e4, fdvUsd: 1e6, volume24hUsd: 1, createdAt: 0, links: [] };
const MIN = 60_000;

function setup(over: Partial<Deps> = {}, cfgOver: object = {}) {
  const w = { now: Date.UTC(2026, 0, 1, 12), price: 1, notes: [] as string[], journal: [] as any[] };
  const cfg = ConfigSchema.parse({
    wallets: [{ address: A, label: "a" }, { address: B, label: "b" }],
    costs: { slippagePct: 0, networkFeeSol: 0 }, ...cfgOver,
  });
  const deps: Deps = {
    getPairs: async () => [PAIR], checkSafety: async () => [],
    narrative: async () => ({ score: 80, theme: "chat", reason: "ok" }),
    quoteBuy: async (_m, s) => BigInt(Math.round((s / w.price) * 1e9)),
    quoteSell: async (_m, r) => (Number(r) / 1e9) * w.price,
    save: () => {}, journal: (e) => w.journal.push(e), notify: (t) => w.notes.push(t), log: () => {}, now: () => w.now, ...over,
  };
  const e = new Engine(cfg, newState(10, w.now), deps);
  const trade = (side: "buy" | "sell", wallet: string, fraction = 1, mint = M) => e.onTrade({ side, wallet, mint, signature: "s", at: w.now, fraction });
  const open = async () => { await trade("buy", A); await trade("buy", B); assert.ok(e.state.positions[M]); };
  return { w, e, trade, open, cfg };
}
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, `${a} != ${b}`);

test("achète quand 2 wallets distincts achètent, pas avant", async () => {
  const { e, trade } = setup();
  await trade("buy", A); await trade("buy", A);
  assert.equal(e.state.positions[M], undefined);
  await trade("buy", B);
  near(e.state.positions[M]!.costSol, 0.2);
  near(e.state.cashSol, 9.8);
});

test("ignore un signal hors fenêtre", async () => {
  const { w, e, trade } = setup();
  await trade("buy", A); w.now += 11 * MIN; await trade("buy", B);
  assert.equal(e.state.positions[M], undefined);
});

test("un refus de sécurité ou une erreur de vérification bloque", async () => {
  for (const checkSafety of [async () => ["gelable"], async () => { throw new Error("RPC"); }]) {
    const { e, trade, w } = setup({ checkSafety });
    await trade("buy", A); await trade("buy", B);
    assert.equal(e.state.positions[M], undefined);
    assert.equal(w.journal[0].type, "reject");
  }
});

test("narrative : bloque, réduit, ou réduit si indisponible", async () => {
  const run = async (narrative: Deps["narrative"]) => {
    const { e, trade } = setup({ narrative });
    await trade("buy", A); await trade("buy", B);
    return e.state.positions[M]?.costSol;
  };
  const score = (s: number) => async () => ({ score: s, theme: "", reason: "" });
  assert.equal(await run(score(39)), undefined);
  assert.equal(await run(score(40)), 0.1);
  assert.equal(await run(score(70)), 0.2);
  assert.equal(await run(null), 0.1);
  assert.equal(await run(async () => { throw new Error("x"); }), 0.1);
});

test("annule si un wallet revend ou si on met en pause pendant l'analyse", async () => {
  for (const during of ["sell", "pause"]) {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const { e, trade } = setup({ checkSafety: async () => { await gate; return []; } });
    await trade("buy", A);
    const pending = trade("buy", B);
    if (during === "sell") await trade("sell", A); else e.setPaused(true);
    release(); await pending;
    assert.equal(e.state.positions[M], undefined);
  }
});

test("refuse un aller-retour trop coûteux", async () => {
  const { e, trade } = setup({ quoteSell: async () => 0.1 });
  await trade("buy", A); await trade("buy", B);
  assert.equal(e.state.positions[M], undefined);
});

test("respecte le nombre maximal de positions avec des analyses simultanées", async () => {
  const { e, trade } = setup({}, { entry: { maxPositions: 1 } });
  await Promise.all(["X", "Y", "Z"].map((c) => c.repeat(40)).flatMap((m) => [trade("buy", A, 1, m), trade("buy", B, 1, m)]));
  assert.equal(Object.keys(e.state.positions).length, 1);
});

test("stop-loss, même en pause", async () => {
  const { w, e, open } = setup();
  await open(); e.setPaused(true);
  w.price = 0.71; await e.tick(); assert.ok(e.state.positions[M]);
  w.price = 0.69; await e.tick(); assert.equal(e.state.positions[M], undefined);
  near(e.state.cashSol, 9.8 + 0.2 * 0.69);
});

test("prises de profit : un palier, puis plusieurs d'un coup", async () => {
  const { w, e, open } = setup();
  await open();
  w.price = 1.5; await e.tick(); await e.tick();
  assert.equal(e.state.positions[M]!.remainingRaw, "134000000");
  near(e.state.cashSol, 9.8 + 0.2 * 0.33 * 1.5);
  w.price = 5; await e.tick();
  assert.equal(e.state.positions[M], undefined);
  near(e.state.cashSol, 9.8 + 0.2 * (0.33 * 1.5 + 0.67 * 5));
});

test("sort quand un wallet suivi vend, pas pour un simple allègement", async () => {
  const { e, trade, open } = setup();
  await open();
  await trade("sell", A, 0.2); await e.tick(); assert.ok(e.state.positions[M]);
  await trade("sell", A, 0.9); await e.tick(); assert.equal(e.state.positions[M], undefined);
});

test("sort à la durée maximale et ne rachète pas pendant le délai", async () => {
  const { w, e, trade, open } = setup();
  await open(); w.now += 240 * MIN; await e.tick();
  assert.equal(e.state.positions[M], undefined);
  await trade("buy", A); await trade("buy", B);
  assert.equal(e.state.positions[M], undefined);
});

test("rug sans route : perte totale après 10 min ; panne réseau : position gardée", async () => {
  let err: Error | null = null;
  const { w, e, open } = setup({ quoteSell: async (_m, r) => { if (err) throw err; return Number(r) / 1e9; } });
  await open();
  err = new Error("réseau"); for (let i = 0; i < 6; i++) { await e.tick(); w.now += 5 * MIN; }
  near(e.state.positions[M]!.valueSol, 0.2);
  assert.equal(w.notes.filter((n) => n.includes("indisponible")).length, 1);
  err = new NoRouteError(); await e.tick(); assert.ok(e.state.positions[M]);
  w.now += 10 * MIN; await e.tick();
  assert.equal(e.state.positions[M], undefined);
  near(e.equity(), 9.8);
});

test("perte du jour : bloque les achats, repart le lendemain", async () => {
  const { w, e, trade, open } = setup({}, { risk: { maxDailyLossSol: 0.05 } });
  await open(); w.price = 0.5; await e.tick();
  assert.equal(e.state.day.halted, true);
  const N = "N".repeat(40);
  await trade("buy", A, 1, N); await trade("buy", B, 1, N);
  assert.equal(e.state.positions[N], undefined);
  w.now += 24 * 60 * MIN;
  await trade("buy", A, 1, N); await trade("buy", B, 1, N);
  assert.ok(e.state.positions[N]);
});

test("arrêt d'urgence : vend tout et met en pause", async () => {
  const { e, open } = setup();
  await open(); await e.panic();
  assert.equal(Object.keys(e.state.positions).length, 0);
  assert.equal(e.state.paused, true);
});

test("frais et glissement comptés à l'achat et à la vente", async () => {
  const { e, open } = setup({}, { costs: { slippagePct: 2, networkFeeSol: 0.002 } });
  await open(); await e.panic();
  near(e.state.cashSol, 10 - 0.202 + (0.2 * 0.98 * 0.98 - 0.002));
});

test("argent fictif : ajouter ou retirer n'est ni un gain ni une perte", async () => {
  const { w, e, open } = setup();
  await open(); w.price = 1.1; await e.tick();
  const gain = () => [e.equity() - e.state.startingSol, e.equity() - e.state.day.startEquity];
  const before = gain();
  e.addFunds(5); near(e.state.cashSol, 14.8); near(gain()[0]!, before[0]!); near(gain()[1]!, before[1]!);
  e.addFunds(-14.8); near(e.state.cashSol, 0);
  assert.throws(() => e.addFunds(-1), /retirer autant/);
  for (const bad of [0, NaN, Infinity, 1e9]) assert.throws(() => e.addFunds(bad), /montant/);
});

const M1 = (stake: number, dailyLoss: number, more: object = {}) => ({ stake, dailyLoss, stopLossPct: 30, takeProfits: [50, 100, 300], protectAfterPct: 25, ...more });
test("argent fictif : la mise et la perte du jour choisies servent et sont gardées", async () => {
  const { w, e, open, cfg } = setup();
  e.setMoney(M1(1, 0.2)); await open(); near(e.state.positions[M]!.costSol, 1);
  w.price = 0.75; await e.tick(); assert.equal(e.state.day.halted, true);
  e.setMoney(M1(1, 0.1)); assert.equal(e.state.day.halted, true);
  e.setMoney(M1(1, 3)); assert.equal(e.state.day.halted, false);
  assert.throws(() => e.setMoney(M1(0, 1)), /plus grandes/); assert.throws(() => e.setMoney(M1(1, NaN)), /plus grandes/);
  const again = ConfigSchema.parse({ wallets: cfg.wallets }); new Engine(again, e.state, {} as never);
  assert.deepEqual([again.entry.positionSol, again.risk.maxDailyLossSol], [1, 3]);
});

test("réglage automatique : la mise suit le solde, sans dépasser la limite", () => {
  const { e, cfg } = setup(), see = () => [cfg.entry.positionSol, cfg.risk.maxDailyLossSol].map((n) => +n.toFixed(4));
  assert.deepEqual(see(), [0.2, 0.5]);
  e.addFunds(-9); assert.deepEqual(see(), [0.1, 0.15]);
  e.addFunds(-0.9); assert.deepEqual(see(), [0.05, 0.05]);
  e.addFunds(50); assert.deepEqual(see(), [0.2, 0.5]);
  e.setMoney(M1(1, 2, { stopLossPct: 20, takeProfits: [40, 80, 200] }));
  e.addFunds(5); assert.deepEqual([see(), cfg.exit.stopLossPct, cfg.exit.takeProfits.map((t) => t.gainPct)], [[1, 2], 20, [40, 80, 200]], "un choix à la main n'est pas écrasé");
  e.setAuto(); assert.deepEqual([see(), cfg.exit.stopLossPct, cfg.exit.takeProfits[0]!.gainPct], [[0.2, 0.5], 30, 50]);
  for (const bad of [{ stopLossPct: 0 }, { stopLossPct: 100 }, { takeProfits: [50, 40, 300] }, { takeProfits: [50] }, { takeProfits: [NaN, 1, 2] }, { protectAfterPct: -1 }]) assert.throws(() => e.setMoney(M1(1, 1, bad)));
});

test("protection : un trade qui a bien monté est vendu s'il revient au prix d'achat", async () => {
  const run = async (top: number, protect: number) => {
    const x = setup(); x.e.setMoney(M1(0.2, 1, { protectAfterPct: protect })); await x.open();
    x.w.price = top; await x.e.tick(); x.w.price = 0.99; await x.e.tick();
    return x.w.journal.find((j) => j.type === "close")?.why as string | undefined;
  };
  assert.match((await run(1.3, 25))!, /protection/); assert.equal(await run(1.2, 25), undefined); assert.equal(await run(1.3, 0), undefined);
});

test("wallets qui font perdre : mise divisée par deux dès la moitié des acheteurs", async () => {
  for (const [weak, cost] of [[[], 0.2], [[A], 0.1], [[A, B], 0.1]] as const) {
    const { e, open, w } = setup({ weakWallets: () => new Set<string>(weak) });
    await open(); near(e.state.positions[M]!.costSol, cost);
    assert.deepEqual(w.journal[0].buyers, [A, B]); assert.equal(/Mise divisée/.test(w.journal[0].reason), weak.length > 0);
  }
});

test("refus : le filtre est noté, une panne n'en a pas", async () => {
  for (const [over, filters] of [[{ checkSafety: async () => ["gelable"] }, ["safety"]], [{ checkSafety: async () => { throw new Error("RPC"); } }, undefined], [{ askRug: async () => ({ problems: ["rug"], text: "" }) }, ["rug"]]] as const) {
    const { trade, w } = setup(over as Partial<Deps>); await trade("buy", A); await trade("buy", B);
    assert.deepEqual(w.journal[0].filters, filters);
  }
});
