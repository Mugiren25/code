/** Graphique de bougies, le même sur tous les écrans : glisser, zoomer, doigts, clavier, moyennes, repères, trades et dessins. */
import { C, MONO, day, hm, num, sheet, when } from "./base.js";

const HOUR = 3_600_000, DAY = 24 * HOUR;
export const SIZES = { "1m": 60_000, "5m": 300_000, "15m": 900_000, "1h": HOUR, "4h": 4 * HOUR, "1j": DAY, lent: DAY };
export const FRAMES = [["1m", "1 min"], ["5m", "5 min"], ["15m", "15 min"], ["1h", "1 h"], ["4h", "4 h"], ["1j", "1 jour"]];
/** Type de marché vu par le bot : couleur, hauteur et épaisseur dans la bande du bas. */
export const KIND = { hausse: [C.up, 0, 5], baisse: [C.down, 5, 5], stagne: ["#5d5b74", 4, 2], violent: [C.sell, 0, 10] };
const SESSIONS = [["Tokyo", "Asia/Tokyo", 540, 930, "rgba(95,201,243,.07)"], ["Londres", "Europe/London", 480, 990, "rgba(169,150,255,.09)"], ["New York", "America/New_York", 570, 960, "rgba(242,193,78,.07)"]];

const ema = (l, n) => { const k = 2 / (n + 1); let e = 0; return l.map((x, i) => { e = i ? e + k * (x.c - e) : x.c; return i < n ? null : e; }); };
/** Prix moyen pondéré par les volumes, remis à zéro chaque jour à 22 h UTC. null si les volumes manquent. */
export function vwap(l) {
  if (!l.length || l.filter((x) => x.v > 0).length < 0.85 * l.length) return null;
  let today = -1, pv = 0, v = 0;
  return l.map((x) => { const d = Math.floor((x.t + 2 * HOUR) / DAY); if (d !== today) { today = d; pv = v = 0; } pv += ((x.h + x.l + x.c) / 3) * x.v; v += x.v; return v ? pv / v : null; });
}
/** Sauts de prix pas encore refermés, après une fermeture du marché. `size` = durée d'une bougie. */
export function gaps(l, size) {
  const out = [], mean = l.reduce((a, x) => a + x.h - x.l, 0) / (l.length || 1);
  for (let i = 1; i < l.length; i++) {
    const p = l[i - 1], b = l[i], up = b.o > p.c;
    if (b.t - p.t < size + HOUR || Math.abs(b.o - p.c) < mean) continue;
    let from = Math.min(p.c, b.o), to = Math.max(p.c, b.o);
    for (let k = i; k < l.length && to > from; k++) up ? (to = Math.min(to, Math.max(from, l[k].l))) : (from = Math.max(from, Math.min(to, l[k].h)));
    if (to - from > mean / 2) out.push({ i, t: b.t, from, to });
  }
  return out;
}
/** Graduations rondes entre deux valeurs. `unit` = pas le plus fin, pour un prix. */
export function ticks(lo, hi, n, unit = 0) {
  const raw = Math.max((hi - lo) / n, unit), p = 10 ** Math.floor(Math.log10(raw) + 1e-9), whole = (k) => !unit || Math.abs(k / unit - Math.round(k / unit)) < 1e-6;
  const step = [1, 2, 2.5, 5, 10].map((k) => k * p).find((k) => k >= raw * (1 - 1e-9) && whole(k)) ?? raw, out = [];
  for (let x = Math.ceil(lo / step - 1e-9) * step + 0; x <= hi + step * 1e-9; x += step) out.push(x);
  return out;
}
/** Décimales qu'il faut pour écrire ces graduations sans les arrondir. */
export const exact = (l) => { let d = 0; while (d < 6 && l.some((x) => Math.abs(x - Number(x.toFixed(d))) > 1e-7)) d++; return d; };
const shifts = new Map();
/** Minute de la journée dans une ville, heure d'été comprise. */
function localMinute(zone, t) {
  const key = `${zone}${Math.floor(t / DAY)}`;
  if (!shifts.has(key)) { const at = Math.floor(t / DAY) * DAY + DAY / 2, p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: zone, day: "numeric", hour: "numeric", minute: "numeric", hourCycle: "h23" }).formatToParts(at).map((x) => [x.type, +x.value])), d = p.day - new Date(at).getUTCDate(); shifts.set(key, (Math.abs(d) > 1 ? -Math.sign(d) : d) * 1440 + p.hour * 60 + p.minute - 720); }
  const m = Math.floor(t / 60_000) + shifts.get(key);
  return { m: ((m % 1440) + 1440) % 1440, wd: new Date(m * 60_000).getUTCDay() };
}

/** `opt.wheel()` vrai = la molette zoome sans clic préalable. `opt.drawn(liste)` = dessins modifiés. */
export function candleChart(host, opt = {}) {
  host.classList.add("graphe");
  host.innerHTML = `<canvas tabindex="0" role="img"></canvas><div class="infobulle" hidden></div>`;
  const cv = host.firstChild, tip = host.lastChild, ptr = new Map();
  let d = null, own = {}, span = 0, endT = null, hover = null, grab = null, right = 78, tool = null, draft = null, scale = null;

  /** Bougies visibles : première, et une après la dernière. `endT` null = le bord droit suit le direct. */
  function view() {
    const l = d.candles, n = l.length;
    if (d.replay) return [0, n];
    const k = Math.min(n, span || (cv.clientWidth < 600 ? 70 : 150));
    let b = n;
    if (endT !== null) b = l.findLastIndex((x) => x.t <= endT) + 1 || n;
    b = Math.max(k, Math.min(n, b));
    return [b - k, b];
  }
  function go(k, b) {
    if (!d?.candles.length || d.replay) return;
    const l = d.candles, n = l.length;
    span = Math.max(Math.min(20, n), Math.min(n, Math.round(k))); b = Math.max(span, Math.min(n, Math.round(b)));
    endT = b >= n ? null : l[b - 1].t; draw(); opt.moved?.();
  }
  /** `at` = endroit qui ne bouge pas, de 0 (gauche) à 1 (droite). */
  function zoom(f, at = 1, from = d && view()) {
    if (!d?.candles.length || d.replay) return;
    const [a, b] = from, k = b - a, m = Math.max(20, Math.min(d.candles.length, Math.round(k * f)));
    go(m, a + (k - m) * at + m);
  }

  function draw() {
    const { g, w, h } = sheet(cv);
    g.font = `11px ${MONO}`; g.textBaseline = "middle"; g.lineWidth = 1; scale = null;
    if (!d) return;
    if (!d.candles.length) { g.fillStyle = C.mut; g.fillText(d.empty ?? "Prix en cours de chargement", 16, 26); tip.hidden = true; return; }
    const { market: mk, size, replay } = d, on = (x) => d.show.has(x), f = (v) => num(v, mk.digits), live = !replay && endT === null, [va, vb] = view(), all = d.candles.slice(va, vb), z = all[all.length - 1];
    if (live && mk.price !== null && mk.at >= z.t && mk.at < z.t + size) all[all.length - 1] = { ...z, c: mk.price, h: Math.max(z.h, mk.price), l: Math.min(z.l, mk.price) }; // dernier prix connu
    const c = all.slice(0, d.shown ?? all.length), last = all[all.length - 1], strip = !replay && d.regimes && on("type"), line = d.line?.slice(va, vb);
    const open = replay ? [replay] : on("trades") ? d.trades.filter((t) => t.closedAt === undefined && t.openedAt < last.t + size) : [], levels = open.flatMap((t) => [t.stop, ...t.legs.map((l) => l.target)]);
    let lo = Math.min(...all.map((x) => x.l), ...levels, ...(line ?? []).filter((x) => x !== null)), hi = Math.max(...all.map((x) => x.h), ...levels, ...(line ?? []).filter((x) => x !== null));
    const pad = (hi - lo) * 0.05 || 1; lo -= pad; hi += pad;
    right = Math.max(56, Math.ceil(g.measureText(f(hi)).width) + 16);
    const R = right, B = strip ? 38 : 22, step = (w - R - 6) / all.length, X = (i) => 6 + (i + 0.5) * step, Y = (p) => 8 + ((hi - p) / (hi - lo)) * (h - B - 8), bw = Math.max(1, step * 0.64), tag = live ? Y(last.c) : null;
    // Du temps vers l'écran : entre deux bougies, et après la dernière.
    const XT = (t) => { const i = all.findLastIndex((x) => x.t <= t); return i < 0 ? X(0) - ((all[0].t - t) / size) * step : X(i) + Math.min(i === all.length - 1 ? 1e9 : 1, (t - all[i].t) / size) * step; };
    scale = { X, Y, XT, step, lo, hi, w, h, B, R, all, price: (y) => hi - ((y - 8) / (h - B - 8)) * (hi - lo), time: (x) => { const i = (x - 6) / step - 0.5, k = Math.max(0, Math.min(all.length - 1, Math.floor(i))); return all[k].t + (i - k) * size; } };

    if (size <= HOUR && on("seances")) for (const [name, zone, from, to, color] of SESSIONS) {
      let start = -1;
      for (let i = 0; i <= all.length; i++) {
        const x = all[i] && localMinute(zone, all[i].t), inside = x && x.wd > 0 && x.wd < 6 && x.m + size / 60_000 > from && x.m < to;
        if (inside && start < 0) start = i;
        if ((!inside || (i && all[i].t - all[i - 1].t > 6 * HOUR)) && start >= 0) { if (i > start) { g.fillStyle = color; g.fillRect(6 + start * step, 0, (i - start) * step, h - B); if ((i - start) * step > 44) { g.fillStyle = C.mut; g.fillText(name, 10 + start * step, SESSIONS.findIndex((s) => s[0] === name) * 13 + 9); } } start = inside ? i : -1; }
      }
    }
    for (const p of ticks(lo, hi, h < 260 ? 4 : 6, 10 ** -mk.digits)) { const y = Y(p); if (y < 6 || y > h - B - 4) continue; g.strokeStyle = C.grid; g.beginPath(); g.moveTo(0, y); g.lineTo(w - R, y); g.stroke(); if (tag === null || Math.abs(y - tag) > 14) { g.fillStyle = C.mut; g.fillText(f(p), w - R + 8, y); } }
    const long = last.t - all[0].t, half = size >= DAY ? DAY / 2 : 0, lab = (t) => (long < 1.5 * DAY ? hm(t) : long > 60 * DAY ? day(t + half, { day: "numeric", month: "short", year: "2-digit" }) : when(t + half).slice(0, w < 600 || half ? 5 : 11));
    g.textAlign = "center"; g.fillStyle = C.mut;
    const nl = w < 420 ? 3 : w < 800 ? 4 : 6;
    // Deux fois la même date de suite : la deuxième montre l'heure.
    for (let i = 1, was = ""; i < nl; i++) { const k = Math.floor((all.length * i) / nl), text = lab(all[k].t); g.fillText(text === was ? hm(all[k].t) : text, X(k), h - 9); was = text; }
    g.textAlign = "left"; g.save(); g.beginPath(); g.rect(0, 0, w - R, h - B); g.clip();

    if (d.zone && on("zone") && (live || replay)) { const a = Y(d.zone.to), b = Y(d.zone.from); g.fillStyle = "rgba(124,92,255,.2)"; g.fillRect(0, a, w - R, Math.max(2, b - a)); }
    if (on("trous") && !replay) for (const x of own.gaps) { if (x.i >= vb) continue; const a = Math.max(0, x.i < va ? 0 : 6 + (x.i - va) * step); g.fillStyle = "rgba(226,77,139,.16)"; g.fillRect(a, Y(x.to), w - R - a, Math.max(2, Y(x.from) - Y(x.to))); g.fillStyle = C.ink; if (Y(x.from) - Y(x.to) > 12) g.fillText("trou", w - R - 40, (Y(x.from) + Y(x.to)) / 2); }
    let holes = 0, marks = 0;
    if (size <= HOUR) c.forEach((b, i) => { if (i && b.t - c[i - 1].t > 2 * HOUR) { holes++; const x = (X(i) + X(i - 1)) / 2; g.strokeStyle = C.axis; g.setLineDash([2, 4]); g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h - B); g.stroke(); g.setLineDash([]); } });
    c.forEach((b, i) => {
      const u = b.c >= b.o, x = X(i), y = Y(Math.max(b.o, b.c)), t = Math.max(1, Math.abs(Y(b.o) - Y(b.c)));
      g.strokeStyle = g.fillStyle = u ? C.up : C.down; g.beginPath(); g.moveTo(x, Y(b.h)); g.lineTo(x, Y(b.l)); g.stroke();
      // Hausse creuse, baisse pleine : la forme suffit sans la couleur.
      if (u && bw > 4) { g.fillStyle = C.deep; g.fillRect(x - bw / 2, y, bw, t); g.strokeRect(x - bw / 2, y, bw, t); } else g.fillRect(x - bw / 2, y, bw, t);
    });
    const curve = (m, color) => { g.strokeStyle = color; g.lineWidth = 1.8; g.beginPath(); let up = false; for (let i = va; i < vb; i++) { if (m[i] === null) { up = false; continue; } const x = X(i - va), y = Y(m[i]); up ? g.lineTo(x, y) : g.moveTo(x, y); up = true; } g.stroke(); g.lineWidth = 1; };
    if (!replay && on("m200")) curve(own.m200, C.amber);
    if (!replay && on("m50")) curve(own.m50, C.blue);
    if (!replay && on("vwap") && own.vwap && size <= HOUR) curve(own.vwap, C.pink);
    // Ligne d'achat du compte lent : en escalier, un palier par journée.
    if (line) { g.strokeStyle = C.warn; g.lineWidth = 1.8; g.beginPath(); let up = false; line.slice(0, c.length).forEach((v, i) => { if (v === null) { up = false; return; } const x = 6 + i * step; up ? g.lineTo(x, Y(v)) : g.moveTo(x, Y(v)); g.lineTo(x + step, Y(v)); up = true; }); g.stroke(); g.lineWidth = 1; }

    const placed = [];
    /** Trait horizontal avec son nom. Deux noms trop proches se mettent côte à côte. */
    const rule = (p, color, text, dash) => {
      const y = Y(p);
      if (y < 0 || y > h - B) return;
      g.strokeStyle = color; g.setLineDash(dash); g.beginPath(); g.moveTo(0, y); g.lineTo(w - R, y); g.stroke(); g.setLineDash([]);
      const m = g.measureText(text).width + 8; let x = 4;
      for (const q of placed.filter((q) => Math.abs(q.y - y) < 15).sort((a, b) => a.x - b.x)) if (x < q.x + q.m && x + m > q.x) x = q.x + q.m + 3;
      placed.push({ x, y, m, text });
    };
    if (!replay) for (const l of d.levels ?? []) rule(l.p, l.color, l.text, l.dash ?? [3, 4]);
    // Bougie d'un instant, ou −1 si elle n'est pas (encore) à l'écran. Une sortie juste après la dernière bougie reste visible.
    const at = (q) => { const i = all.findLastIndex((x) => x.t <= q); return i >= c.length || (i === all.length - 1 && q >= last.t + (replay ? DAY : size)) ? -1 : i; };
    const entry = (q, p, dir) => { const i = at(q); if (i < 0) return; marks++; const x = X(i), y = Y(p) + (dir > 0 ? 13 : -13); g.fillStyle = "#fff"; g.strokeStyle = C.bg; g.lineWidth = 1.5; g.beginPath(); g.moveTo(x, y - dir * 7); g.lineTo(x - 6, y + dir * 4); g.lineTo(x + 6, y + dir * 4); g.closePath(); g.fill(); g.stroke(); g.lineWidth = 1; };
    const exit = (q, p, win) => { const i = at(q); if (i < 0) return; marks++; g.fillStyle = win ? C.up : C.down; g.strokeStyle = "#fff"; g.lineWidth = 1.5; g.fillRect(X(i) - 4.5, Y(p) - 4.5, 9, 9); g.strokeRect(X(i) - 4.5, Y(p) - 4.5, 9, 9); g.lineWidth = 1; };
    for (const t of open) { const of = t.who ? ` (${t.who})` : ""; rule(t.stop, C.down, `Stop${of}`, [5, 4]); rule(t.entry, C.ink, `Entrée${of}`, [2, 3]); t.legs.forEach((l, i) => rule(l.target, C.up, t.legs.length > 1 ? `Objectif ${i + 1}${of}` : `Objectif${of}`, [5, 4])); }
    // Les noms après tous les traits, pour qu'aucun trait ne les barre.
    for (const q of placed) { g.fillStyle = C.deep; g.fillRect(q.x, q.y - 7.5, q.m, 15); g.fillStyle = C.ink; g.fillText(q.text, q.x + 4, q.y); }
    for (const t of replay ? open : on("trades") ? d.trades : []) for (const l of t.legs) { if (l.filledAt) entry(l.filledAt, l.price, t.dir); if (l.exitAt) exit(l.exitAt - 1, l.exit, l.r > 0); }
    if (!replay) for (const x of [...(d.drawings ?? []), ...(draft ? [draft] : [])]) sketch(g, x, w - R);
    g.restore();

    if (strip) for (let i = va; i < vb; i++) { const [color, y, k] = KIND[d.regimes[i]] ?? KIND.stagne; g.fillStyle = color; g.fillRect(6 + (i - va) * step, h - B + 3 + y, step + 0.6, k); }
    const box = (y, text, back, ink) => { g.fillStyle = back; g.fillRect(w - R + 3, y - 8.5, R - 4, 17); g.fillStyle = ink; g.fillText(text, w - R + 8, y); };
    if (tag !== null) { g.strokeStyle = C.violet; g.setLineDash([2, 3]); g.beginPath(); g.moveTo(0, tag); g.lineTo(w - R, tag); g.stroke(); g.setLineDash([]); box(tag, f(last.c), C.violet, C.bg); }

    const i = hover && !tool ? Math.max(0, Math.min(c.length - 1, Math.floor((hover.x - 6) / step))) : -1;
    if (i >= 0 && c[i]) {
      const b = c[i], x = X(i), m = own.m50[va + i], n = own.m200[va + i], v = own.vwap?.[va + i], buy = line?.[i], y = hover.y;
      g.strokeStyle = "#6a6880"; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h - B); g.stroke();
      if (y > 0 && y < h - B) { g.setLineDash([2, 3]); g.beginPath(); g.moveTo(0, y); g.lineTo(w - R, y); g.stroke(); g.setLineDash([]); box(y, f(scale.price(y)), "#34324a", C.ink); }
      tip.textContent = [size >= DAY ? day(b.t + DAY / 2) : when(b.t), `Ouverture ${f(b.o)}`, `Plus haut ${f(b.h)}`, `Plus bas ${f(b.l)}`, `Fermeture ${f(b.c)}`, ...(!replay && on("m50") && m !== null ? [`Moyenne 50 : ${f(m)}`] : []), ...(!replay && on("m200") && n !== null ? [`Moyenne 200 : ${f(n)}`] : []), ...(!replay && on("vwap") && size <= HOUR && v ? [`VWAP : ${f(v)}`] : []), ...(buy ? [`Ligne d'achat : ${f(buy)}`] : []), ...(strip ? [`Marché : ${d.regimes[va + i]}`] : [])].join("\n");
      tip.hidden = false; tip.style.left = `${x > (w - R) / 2 ? Math.max(4, x - tip.offsetWidth - 12) : x + 12}px`; tip.style.top = "8px";
    } else tip.hidden = true;
    own.seen = { holes, marks, live };
  }

  // --- Dessins à la main, gardés en heure et en prix : ils restent à leur place quand on change de zoom ou de durée.
  function sketch(g, x, w) {
    const { XT, Y } = scale; g.strokeStyle = x === draft ? C.ink : C.cy; g.lineWidth = 1.6;
    if (x.type === "zone") { const a = XT(x.a.t), b = XT(x.b.t), p = Y(x.a.p), q = Y(x.b.p); g.fillStyle = "rgba(95,201,243,.13)"; g.fillRect(Math.min(a, b), Math.min(p, q), Math.abs(b - a), Math.abs(q - p)); g.strokeRect(Math.min(a, b), Math.min(p, q), Math.abs(b - a), Math.abs(q - p)); }
    else { g.beginPath(); if (x.type === "plat") { g.moveTo(0, Y(x.a.p)); g.lineTo(w, Y(x.a.p)); } else { g.moveTo(XT(x.a.t), Y(x.a.p)); g.lineTo(XT(x.b.t), Y(x.b.p)); } g.stroke(); }
    if (x.type === "plat") { g.fillStyle = C.cy; g.fillText(num(x.a.p, d.market.digits), w - 70, Y(x.a.p) - 8); }
    g.lineWidth = 1;
  }
  const point = (e) => ({ t: scale.time(e.offsetX), p: scale.price(e.offsetY) });
  /** Distance d'un point de l'écran à un dessin, en pixels. */
  function away(x, px, py) {
    const { XT, Y } = scale;
    if (x.type === "plat") return Math.abs(Y(x.a.p) - py);
    const [ax, ay, bx, by] = [XT(x.a.t), Y(x.a.p), XT(x.b.t), Y(x.b.p)];
    if (x.type === "zone") return px >= Math.min(ax, bx) - 4 && px <= Math.max(ax, bx) + 4 && py >= Math.min(ay, by) - 4 && py <= Math.max(ay, by) + 4 ? 0 : 99;
    const L = (bx - ax) ** 2 + (by - ay) ** 2 || 1, k = Math.max(0, Math.min(1, ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / L));
    return Math.hypot(ax + k * (bx - ax) - px, ay + k * (by - ay) - py);
  }
  function drawStart(e) {
    if (tool === "effacer") { const l = d.drawings ?? [], near = l.map((x) => away(x, e.offsetX, e.offsetY)), i = near.indexOf(Math.min(...near)); if (near[i] < 10) opt.drawn?.(l.filter((_, k) => k !== i)); return; }
    const p = point(e);
    if (tool === "plat") return opt.drawn?.([...(d.drawings ?? []), { type: "plat", a: p }]);
    if (draft) return drawEnd(e);
    draft = { type: tool, a: p, b: p, from: [e.offsetX, e.offsetY] }; draw();
  }
  /** Fin d'un trait : en relâchant après avoir glissé, ou au deuxième clic. */
  function drawEnd(e) { if (!draft) return; const { type, a } = draft, b = point(e); draft = null; opt.drawn?.([...(d.drawings ?? []), { type, a, b }]); }

  const plotW = () => cv.clientWidth - right - 6, frac = (x) => Math.max(0, Math.min(1, (x - 6) / plotW())), ready = () => d?.candles.length && scale;
  const hold = () => { const x = [...ptr.values()]; grab = x.length ? { v: view(), x: x[0], d: x.length > 1 ? Math.abs(x[0] - x[1]) : 0, mid: x.length > 1 ? (x[0] + x[1]) / 2 : 0, moved: x.length > 1 } : null; };
  cv.onpointerdown = (e) => { if (!ready() || e.button) return; if (tool && !d.replay) { cv.setPointerCapture(e.pointerId); return drawStart(e); } if (d.replay) return; ptr.set(e.pointerId, e.offsetX); cv.setPointerCapture(e.pointerId); hold(); };
  cv.onpointermove = (e) => {
    if (!ready()) return;
    hover = { x: e.offsetX, y: e.offsetY };
    if (draft) { draft.b = point(e); return draw(); }
    if (!ptr.has(e.pointerId)) return draw();
    ptr.set(e.pointerId, e.offsetX);
    const x = [...ptr.values()], [a, b] = grab.v;
    if (x.length > 1) { if (grab.d > 10) zoom(grab.d / Math.max(10, Math.abs(x[0] - x[1])), frac(grab.mid), grab.v); return; }
    const m = e.offsetX - grab.x;
    if (!grab.moved && Math.abs(m) < 4) return;
    grab.moved = true; hover = null; go(b - a, b - m / (plotW() / (b - a)));
  };
  cv.onpointerup = cv.onpointercancel = (e) => {
    if (draft) { if (Math.hypot(e.offsetX - draft.from[0], e.offsetY - draft.from[1]) > 6) drawEnd(e); return; }
    const tap = e.type === "pointerup" && grab && !grab.moved; ptr.delete(e.pointerId); hold();
    if (tap && ready()) { hover = { x: e.offsetX, y: e.offsetY }; draw(); }
  };
  cv.onpointerleave = (e) => { if (e.pointerType !== "touch" && !ptr.size && !draft) { hover = null; draw(); } };
  // La molette ne zoome qu'après un clic sur le graphique : sinon elle fait défiler la page, comme d'habitude.
  cv.addEventListener("wheel", (e) => { if (!ready() || d.replay || (!e.ctrlKey && document.activeElement !== cv && !opt.wheel?.())) return; e.preventDefault(); zoom(Math.exp(Math.max(-60, Math.min(60, e.deltaY)) / 300), frac(e.offsetX)); }, { passive: false });
  cv.onkeydown = (e) => {
    if (e.key === "Escape" && draft) { draft = null; return draw(); }
    if (!ready() || d.replay) return;
    const [a, b] = view(), k = b - a, s = Math.max(1, Math.round(k / 10)), run = { ArrowLeft: () => go(k, b - s), ArrowRight: () => go(k, b + s), "+": () => zoom(0.75), "=": () => zoom(0.75), "-": () => zoom(1.33), End: () => go(k, 1e9) }[e.key];
    if (run) { e.preventDefault(); run(); }
  };

  return {
    /** Nouveau contenu : { candles, market, size, show, trades, zone, regimes, line, levels, drawings, replay, shown, label }. */
    set(next) {
      if (own.from !== next.candles) own = { from: next.candles, m50: ema(next.candles, 50), m200: ema(next.candles, 200), vwap: vwap(next.candles), gaps: gaps(next.candles, next.size) };
      d = next; cv.style.opacity = 1; cv.setAttribute("aria-label", `${next.label ?? "Graphique des prix"}. Flèches gauche et droite pour se déplacer, plus et moins pour zoomer.`); draw();
    },
    /** L'ancien graphique pâlit en attendant le nouveau. */
    wait() { cv.style.opacity = 0.35; hover = null; tip.hidden = true; },
    reset() { span = 0; endT = null; }, live: () => endT === null, now() { endT = null; draw(); }, zoom, draw, focus: () => cv.focus({ preventScroll: true }),
    tool(name) { tool = name; draft = null; cv.style.cursor = name ? "crosshair" : ""; draw(); },
    /** Ce qui est visible en ce moment, pour la légende. */
    seen: () => own.seen ?? { holes: 0, marks: 0, live: true }, hasVolume: () => own.vwap != null, hasGaps: () => own.gaps?.length > 0,
  };
}
