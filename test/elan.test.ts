import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { prepare } from "../src/trading/analysis.ts";
import { DAY, HOUR, marketOf, type Candle } from "../src/trading/data.ts";
import { look, order, RULES, wave, type Rules, type Wave } from "../src/trading/elan.ts";

const [four, one] = RULES as [Rules, Rules], T0 = Date.UTC(2026, 0, 5), near = (a: number, b: number, e = 1e-6) => assert.ok(Math.abs(a - b) < e, `${a} ≠ ${b}`);
/** Bougie de la taille du bot, coupée en heures : le plus bas d'abord, le plus haut ensuite. */
type Bar = [o: number, h: number, l: number, c: number, v?: number];
const hours = (bars: Bar[], size: number, from = T0): Candle[] => bars.flatMap(([o, h, l, c, v = 100], i) => {
  const n = size / HOUR, t = from + i * size;
  if (n === 1) return [{ t, o, h, l, c, v }];
  return Array.from({ length: n }, (_, k) => k === 0 ? { t, o, h: o, l, c: o, v: v / n } : k === n - 1 ? { t: t + k * HOUR, o, h, l: Math.min(o, c), c, v: v / n } : { t: t + k * HOUR, o, h: o, l: o, c: o, v: v / n });
});
/** Marché calme qui monte à peine : un ATR d'environ 1, toujours au-dessus de ses moyennes. */
const calm = (n: number): Bar[] => Array.from({ length: n }, (_, i) => { const p = 100 + i * 0.01; return [p, p + 0.5, p - 0.5, p + 0.01]; });
const N = 1300, P = 100 + N * 0.01, GREEN: Bar = [P, P + 3, P - 0.1, P + 2.9, 200], RED: Bar = [P, P + 0.1, P - 3, P - 2.9, 200];
const make = (r: Rules, last: Bar[], n = N, from = T0) => { const c = hours([...calm(n), ...last], r.size, from); return wave(r, prepare(c), "crypto", c.at(-1)!.t + HOUR); };
const last = (w: Wave) => w.sign.at(-1);

test("bougie d'élan : grande, fermée dans son quart, et au-delà des 20 bougies d'avant", () => {
  for (const r of RULES) {
    assert.equal(last(make(r, [GREEN])), 1, r.id); assert.equal(last(make(r, [RED])), -1, r.id);
    assert.equal(last(make(r, [])), 0, "une bougie calme n'est rien");
    // Trop petite : moins de 2 fois le mouvement moyen, même si elle bat le record.
    assert.equal(last(make(r, [[P, P + 1.7, P - 0.1, P + 1.7]])), 0);
    // Longue mèche en haut : elle ferme sous son dernier quart.
    assert.equal(last(make(r, [[P, P + 4, P - 0.1, P + 2.9]])), 0);
    assert.equal(last(make(r, [[P, P + 0.1, P - 4, P - 2.9]])), 0);
    // Un sommet plus haut il y a 20 bougies bloque, il y a 21 bougies il ne compte plus.
    const peak = (back: number) => { const b = calm(N); b[N - back] = [P, P + 3, P - 0.4, P]; const c = hours([...b, GREEN], r.size); return last(wave(r, prepare(c), "crypto", c.at(-1)!.t + HOUR)); };
    assert.equal(peak(20), 0); assert.equal(peak(21), 1);
  }
});

test("marchés : le bot 4 h évite le forex, que l'auteur de la vidéo déconseille, et le bot 1 h garde les 5 marchés du départ", () => {
  assert.deepEqual([...four.markets].sort(), ["argent", "btc", "eth", "nasdaq", "or", "petrole", "sol", "sp500"]);
  assert.deepEqual([...one.markets].sort(), ["btc", "eth", "eurusd", "or", "sol"]);
});

test("la taille se compare au mouvement moyen d'avant la bougie : 2 fois juste suffit", () => {
  const c = hours(calm(N), HOUR), a = prepare(c).atr.at(-1)!, exact = (k: number): Bar => [P, P + k * a, P, P + k * a];
  assert.equal(last(make(one, [exact(2.0001)])), 1); assert.equal(last(make(one, [exact(1.9999)])), 0);
});

test("bot 4 h : achat seulement, et seulement au-dessus de la moyenne des 200 bougies", () => {
  const up = make(four, [GREEN]), i = up.c.length - 1;
  assert.deepEqual(look(four, up, i), { dir: 1, missing: [] });
  assert.equal(look(four, up, i - 1), null, "pas de bougie d'élan");
  assert.match(look(four, make(four, [RED]), i)!.missing.join(), /baisse/);
  // Un marché qui a beaucoup baissé : la même bougie verte est sous sa moyenne.
  const fall: Bar[] = Array.from({ length: N }, (_, k) => { const p = 100 + (N - k) * 0.05; return [p, p + 0.5, p - 0.5, p - 0.05]; }), w = make(four, []);
  const c = hours([...fall, [100, 103, 99.9, 102.9]], four.size), low = wave(four, prepare(c), "crypto", c.at(-1)!.t + HOUR);
  assert.equal(last(low), 1); assert.match(look(four, low, low.c.length - 1)!.missing.join(), /200/);
  // Sans 200 bougies, pas de moyenne : pas de trade.
  assert.match(look(four, make(four, [GREEN], 150), 150)!.missing.join(), /200/); assert.ok(w);
});

test("bot 1 h : dans les deux sens, en semaine, dans la tendance du jour, avec un gros volume", () => {
  const w = make(one, [GREEN]), i = w.c.length - 1, missing = (x: Wave) => look(one, x, x.c.length - 1)!.missing;
  assert.equal(new Date(w.c[i]!.t).getUTCDay(), 6, "la bougie du test tombe un samedi");
  assert.deepEqual(missing(w), ["pas d'entrée le week-end"]);
  const monday = T0 + 2 * DAY; // la même bougie, un lundi
  assert.deepEqual(missing(make(one, [GREEN], N, monday)), []);
  assert.match(missing(make(one, [[GREEN[0], GREEN[1], GREEN[2], GREEN[3], 149]], N, monday)).join(), /volume trop faible \(1,5 fois/); // 1,49 fois la moyenne
  assert.deepEqual(missing(make(one, [[GREEN[0], GREEN[1], GREEN[2], GREEN[3], 0]], N, monday)), ["volume inconnu"]);
  // À la vente : la tendance du jour monte, donc non.
  assert.match(missing(make(one, [RED], N, monday)).join(), /50 dernières journées/);
  // Tendance du jour à la baisse : la vente passe, l'achat non.
  const fall: Bar[] = Array.from({ length: N }, (_, k) => { const p = 200 - k * 0.01; return [p, p + 0.5, p - 0.5, p - 0.01]; }), q = 200 - N * 0.01;
  const down = (b: Bar) => { const c = hours([...fall, b], HOUR, monday); return wave(one, prepare(c), "crypto", c.at(-1)!.t + HOUR); };
  assert.deepEqual(missing(down([q, q + 0.1, q - 3, q - 2.9, 200])), []); assert.match(missing(down([q, q + 3, q - 0.1, q + 2.9, 200])).join(), /50 dernières journées/);
});

test("ordre : stop à 1,5 ATR en 4 h et 3 ATR en 1 h, ni objectif, ni durée maximum", () => {
  for (const [r, k] of [[four, 1.5], [one, 3]] as const) {
    const w = make(r, [GREEN], N, T0 + 2 * DAY), i = w.c.length - 1, s = order(r, w, i, 2);
    near(s.stopDist, k * w.atr[i]!); assert.equal(s.dir, 1); assert.equal(s.method, r.id);
    assert.deepEqual(s.legs, [{ offset: 0 }]); assert.equal(s.holdHours, undefined); assert.match(s.reason, /^Bougie d'élan verte, \d,\d fois le mouvement moyen, fermée à \d+,\d\d, au-dessus du plus haut des 20 bougies d'avant \(\d+,\d\d\)$/, "nombres à la française");
  }
});

test("rien ne se redessine : couper la fin ne change aucune bougie déjà terminée", () => {
  let x = 7, p = 100; const rnd = () => (x = (x * 16807) % 2147483647) / 2147483647;
  const c = Array.from({ length: 4000 }, (_, i): Candle => { const o = p; p *= 1 + (rnd() - 0.5) * (i % 90 < 4 ? 0.04 : 0.008); return { t: T0 + i * HOUR, o, h: Math.max(o, p) * (1 + rnd() * 0.002), l: Math.min(o, p) * (1 - rnd() * 0.002), c: p, v: 1 + rnd() * 9 }; });
  for (const r of RULES) {
    const all = wave(r, prepare(c), "forex", T0 + 4000 * HOUR); let seen = 0;
    for (const n of [2501, 2999, 3402]) {
      const w = wave(r, prepare(c.slice(0, n)), "forex", T0 + n * HOUR), i = w.c.length - 1;
      assert.ok(w.c[i]!.t + r.size <= T0 + n * HOUR, "la bougie en cours ne compte pas");
      assert.deepEqual(w.c, all.c.slice(0, i + 1)); assert.deepEqual([...w.sign], [...all.sign.slice(0, i + 1)]);
      for (const k of ["atr", "trend", "high", "low", "volume"] as const) assert.deepEqual([...w[k]], [...all[k].slice(0, i + 1)], k);
      for (let k = 0; k <= i; k++) { assert.deepEqual(look(r, w, k), look(r, all, k)); if (w.sign[k]) seen++; }
    }
    assert.ok(seen > 5, `${r.id} : ${seen} bougies d'élan`);
  }
});

test("l'exemple de la vidéo : Bitcoin en 4 h, bougie d'élan du 8 janvier 2023, sortie sur la bougie rouge du 9 février", () => {
  const f = JSON.parse(readFileSync(join(import.meta.dirname, "prix-btc-2023.json"), "utf8")) as { from: number; hours: [number, number, number, number][] };
  const c = f.hours.map(([o, h, l, k], i): Candle => ({ t: f.from + i * HOUR, o, h, l, c: k, v: 1 })), w = wave(four, prepare(c), "crypto", c.at(-1)!.t + HOUR), at = (d: string) => w.c.findIndex((b) => b.t === Date.parse(d));
  // La vidéo : entrée le 9 janvier à 17 128 $, stop à 132 $, bougie de 3,4 ATR. Autre Bourse ici, donc quelques dollars d'écart.
  const i = at("2023-01-08T20:00Z"), s = order(four, w, i, marketOf("btc").digits);
  assert.deepEqual(look(four, w, i), { dir: 1, missing: [] }); near(w.c[i + 1]!.o, 17_128, 20); near(s.stopDist, 132, 12); near((w.c[i]!.h - w.c[i]!.l) / w.atr[i - 1]!, 3.4, 0.15);
  // Première bougie rouge d'élan ensuite : la vidéo sort le 9 février à 22 520 $.
  const out = w.sign.findIndex((x, k) => k > i && x === -1); assert.equal(new Date(w.c[out]!.t).toISOString().slice(0, 13), "2023-02-09T00"); near(w.c[out + 1]!.o, 22_520, 20);
  assert.ok(w.c.slice(i + 1, out + 1).every((b) => b.l > w.c[i + 1]!.o - s.stopDist), "le stop n'est jamais touché");
});
