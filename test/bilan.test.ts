import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Daily, dayMessage, dayText, lastSlot, type DayData } from "../src/daily.ts";
import { parseQuotes, Refused, type Quote } from "../src/refused.ts";
import { walletScores } from "../src/scores.ts";
import type { JournalEntry } from "../src/web.ts";

const W = [{ address: "a", label: "Ana" }, { address: "b", label: "Bob" }], MIN = 60_000, H = 60 * MIN;
const close = (pnlSol: number, buyers: string[] | undefined, at = 1, mint = "m"): JournalEntry => ({ type: "close", at, mint, name: mint, pnlSol, costSol: 1, why: "stop-loss", ...(buyers ? { buyers } : {}) });
const many = (n: number, pnl: number, who = ["a"]) => Array.from({ length: n }, () => close(pnl, who));

test("note des wallets : jugé après 10 trades, sur la moyenne et pas sur le nombre de pertes", () => {
  const level = (l: JournalEntry[]) => walletScores(l, W).get("a")?.level;
  assert.equal(level([]), undefined);
  assert.equal(level(many(9, -0.5)), "new"); assert.equal(level(many(10, -0.5)), "bad");
  assert.equal(level(many(20, -0.5)), "drop"); assert.equal(level(many(20, -0.03)), "good", "petites pertes normales");
  assert.equal(level([...many(18, -0.3), ...many(2, 5)]), "good", "2 gros gains paient 18 pertes");
  assert.deepEqual(walletScores([close(1, ["a", "b"])], W).get("b"), { trades: 1, wins: 1, avgPct: 100, level: "new" });
});

test("note des wallets : retrouve les acheteurs des anciens trades par leur nom", () => {
  const old: JournalEntry[] = [{ type: "buy", mint: "m", reason: "Ana, Bob ont acheté. Narrative non notée." }, close(-0.5, undefined)];
  assert.deepEqual([...walletScores(old, W).keys()], ["a", "b"]);
  assert.equal(walletScores(old, [W[0]!, { address: "c", label: "Ana" }]).size, 0, "deux wallets du même nom : personne n'est noté");
});

const setup = () => {
  const path = join(mkdtempSync(join(tmpdir(), "ref-")), "refused.json"), prices = new Map<string, Quote>(), calls: string[][] = [];
  const quotes = async (m: string[]) => { calls.push(m); return new Map(m.flatMap((x) => (prices.has(x) ? [[x, prices.get(x)!] as const] : []))); };
  const reject = (mint: string, at: number, filters: string[] | undefined = ["rug"]) => ({ type: "reject", at, mint, name: mint, ...(filters ? { filters } : {}) });
  return { path, prices, calls, quotes, reject, make: () => new Refused(path, quotes, () => {}) };
};

test("tokens refusés : prix au refus, à 1 h et à 24 h, même après un redémarrage", async () => {
  const s = setup(), T = 1e12; let r = s.make();
  for (const m of ["x", "y", "z"]) { r.note(s.reject(m, T)); s.prices.set(m, { price: 1, liquidity: 50_000 }); }
  r.note(s.reject("x", T + 5)); assert.equal(r.list.length, 3, "un token refusé deux fois compte une fois");
  r.note({ type: "reject", at: T, mint: "panne" }); assert.equal(r.list.length, 3, "une panne n'est pas un avis");
  await r.tick(T + MIN); assert.equal(s.calls.length, 1); await r.tick(T + 2 * MIN); assert.equal(s.calls.length, 1, "rien à demander avant 1 h");
  s.prices.set("x", { price: 0.2, liquidity: 9000 }); s.prices.set("y", { price: 3, liquidity: 9000 }); s.prices.set("z", { price: 1.1, liquidity: 9000 });
  r = s.make(); await r.tick(T + H);
  assert.deepEqual(r.view().h1, { checked: 3, down: 1, up: 1 });
  s.prices.set("y", { price: 9, liquidity: 3 }); // liquidité retirée : le prix affiché ment
  await r.tick(T + 24 * H);
  assert.equal(r.of("y")!.h24, -100);
  assert.deepEqual(r.view().byFilter, [{ name: "RugCheck", checked: 3, down: 2, up: 0 }]);
  assert.deepEqual(r.between(T, T + 24 * H), { checked: 3, down: 2, up: 0 }); assert.equal(r.between(T + 24 * H, T + 48 * H).checked, 0);
});

test("tokens refusés : un prix manqué reste inconnu, jamais inventé", async () => {
  const s = setup(), T = 1e12, r = s.make();
  r.note(s.reject("tard", T)); await r.tick(T + 10 * MIN); assert.equal(r.list.length, 0, "prix de départ trop tardif");
  s.prices.set("x", { price: 1, liquidity: null }); r.note(s.reject("x", T)); await r.tick(T + MIN);
  s.prices.delete("x"); await r.tick(T + H); assert.equal(r.of("x")!.h1, null); const n = s.calls.length;
  await r.tick(T + H + MIN); assert.equal(s.calls.length, n, "introuvable : pas redemandé à chaque passage");
  await r.tick(T + 40 * H); assert.deepEqual(r.view().h24, { checked: 0, down: 0, up: 0 }); assert.equal(r.view().waiting, 0);
  s.prices.set("b", { price: 1, liquidity: 9000 }); r.note(s.reject("b", T + 41 * H)); r.note({ type: "buy", at: T + 41 * H, mint: "b" });
  assert.equal(r.of("b"), null, "acheté finalement : plus un refus");
  const bad = new Refused(s.path, async () => { throw new Error("réseau"); }, () => {}); bad.note(s.reject("c", T)); await bad.tick(T + MIN); assert.equal(bad.list.at(-1)!.mint, "c");
  writeFileSync(s.path, "{"); assert.equal(s.make().list.length, 0);
});

test("tokens refusés : garde la pool la plus liquide du bon token", () => {
  const p = (address: string, priceUsd: string, usd: number) => ({ baseToken: { address }, priceUsd, liquidity: { usd } });
  assert.deepEqual([...parseQuotes([p("x", "1", 5), p("x", "2", 50), p("autre", "9", 500)], ["x", "y"])], [["x", { price: 2, liquidity: 50 }]]);
});

test("bilan : une fois par soir, en retard si l'ordinateur était éteint", () => {
  const path = join(mkdtempSync(join(tmpdir(), "day-")), "daily.json"), at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).getTime();
  assert.equal(lastSlot(at(10, 20), 21), at(9, 21)); assert.equal(lastSlot(at(10, 21), 21), at(10, 21));
  const d = new Daily(path, 21, at(10, 15)); assert.equal(d.due(at(10, 20, 59)), null);
  assert.deepEqual(d.due(at(10, 21, 1)), { from: at(9, 21), to: at(10, 21), late: false });
  d.done(at(10, 21)); assert.equal(new Daily(path, 21, at(10, 22)).due(at(10, 22)), null);
  assert.deepEqual(new Daily(path, 21, at(13, 9)).due(at(13, 9)), { from: at(10, 21), to: at(12, 21), late: true });
  writeFileSync(path, "abîmé"); assert.equal(new Daily(path, 21, at(13, 9)).due(at(13, 9)), null);
  assert.equal(JSON.parse(readFileSync(path, "utf8")).last, at(12, 21));
});

test("bilan : gains, meilleur wallet, pire trade, seulement sur la période", () => {
  const entries = [close(9, ["b"], 5, "AVANT"), close(0.4, ["a"], 20, "PEPE"), close(-0.3, ["b"], 21, "RUG"), { type: "reject", at: 22, mint: "z" }, close(9, ["b"], 99, "APRES")];
  const data: DayData = { entries, wallets: W, scores: walletScores(many(20, -0.5), W), refused: { checked: 5, down: 3, up: 1 }, equity: 10.1, open: 1, openPnl: -0.02, unit: "SOL" };
  const p = { from: 10, to: 50, late: false }, text = dayText(data, p);
  for (const s of ["+0.1000 SOL", "2 trades : 1 gagné, 1 perdu", "Meilleur trade : PEPE", "Pire trade : RUG −0.3000 SOL, stop-loss", "Meilleur wallet : Ana, +40 %", "Refus : 1", "5, dont 3 en forte baisse", "À enlever : Ana (−50 % par trade)", "1 trade encore ouvert"]) assert.ok(text.includes(s), `${s}\n${text}`);
  assert.ok(!/AVANT|APRES/.test(text));
  assert.match(dayText({ ...data, entries: [] }, p), /Aucun trade terminé/);
  assert.match(dayMessage([{ name: "Solana", text }], { ...p, late: true }, true), /en retard[\s\S]*ARGENT RÉEL/);
});
