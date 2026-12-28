/** Petits graphiques : barres, courbes, cases colorées et surface en 3D. */
import { C, esc, MONO, num, sheet, signed } from "./base.js";
import { exact, ticks } from "./graphe.js";

const fixed = (x) => x.toFixed(1);
const wrap = (w, h, label, body) => `<svg class="trace" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(label)}">${body}</svg>`;
/** Nom sous l'axe : ceux du bord droit reculent au lieu d'être coupés. */
const under = (x, w, h, s) => (x > w - 22 ? text(w - 2, h - 6, s, "end") : text(x, h - 6, s, "middle"));
/** Garde seulement les noms qui ont la place de s'écrire. */
const spaced = (l, X) => { let last = -99; return l.filter(([i, s]) => { const x = X(i); if (x - last < s.length * 6.4 + 12) return false; last = x; return true; }); };
/** Graduations de l'axe de gauche, et place qu'il faut pour les écrire en entier. */
const scale = (lo, hi, unit) => { const at = ticks(lo, hi, 4), d = exact(at), names = at.map((x) => num(x, d) + unit); return { at: at.map((x, i) => [x, names[i]]), L: Math.ceil(Math.max(46, 12 + 6.4 * Math.max(0, ...names.map((s) => s.length)))) }; };
const text = (x, y, s, anchor = "start", more = "") => `<text x="${fixed(x)}" y="${fixed(y)}" text-anchor="${anchor}" ${more}>${esc(s)}</text>`;

/** Barres verticales autour de zéro. `items` = { name, sub, v, tip, dim }. `sub` = deuxième ligne sous le nom. */
export function bars({ w, h, items, label, unit = " %", digits = 1 }) {
  const T = 10, B = items[0]?.sub ? 40 : 22, v = items.map((x) => x.v ?? 0), max = Math.max(0, ...v), min = Math.min(0, ...v), pad = (max - min) * 0.08 || 1, hi = max && max + pad, lo = min && min - pad, { at, L } = scale(lo, hi > lo ? hi : lo + 1, unit), W = w - L - 6, step = W / items.length, bw = Math.min(34, step * 0.66), Y = (x) => T + ((hi - x) / (hi - lo || 1)) * (h - T - B), zero = Y(0);
  const each = Math.ceil(30 / step);
  return wrap(w, h, label, at.map(([x, s]) => `<line class="gr" x1="${L}" x2="${w - 6}" y1="${fixed(Y(x))}" y2="${fixed(Y(x))}"/>${text(L - 6, Y(x) + 4, s, "end")}`).join("")
    + items.map((x, i) => {
      const cx = L + (i + 0.5) * step, a = cx - bw / 2, b = cx + bw / 2, y = Y(x.v ?? 0), r = Math.min(3, Math.abs(y - zero), bw / 2), s = y < zero ? 1 : -1;
      return (x.v === null || x.v === 0 ? "" : `<path d="M${fixed(a)} ${fixed(zero)}V${fixed(y + s * r)}Q${fixed(a)} ${fixed(y)} ${fixed(a + r)} ${fixed(y)}H${fixed(b - r)}Q${fixed(b)} ${fixed(y)} ${fixed(b)} ${fixed(y + s * r)}V${fixed(zero)}Z" fill="${x.v > 0 ? C.up : C.down}"${x.dim ? ` opacity=".45"` : ""}/>`)
        + (i % each ? "" : text(cx, h - B + 16, x.name, "middle") + (x.sub ? text(cx, h - 6, x.sub, "middle", `style="fill:${C.ink}"`) : "")) + `<rect class="touche" x="${fixed(L + i * step)}" y="0" width="${fixed(step)}" height="${h}" data-tip="${esc(x.tip ?? `${x.name} : ${signed(x.v ?? 0, digits, unit)}`)}"/>`;
    }).join("") + `<line class="ax" x1="${L}" x2="${w - 6}" y1="${fixed(zero)}" y2="${fixed(zero)}"/>`);
}

/** Barres couchées autour de zéro. `items` = { name, v, text, tip }. `text` = valeur écrite au bout de la barre. */
export function rows({ w, items, label, unit = "", digits = 0, step = 27 }) {
  const texts = items.map((x) => x.text ?? signed(x.v, digits, unit)), wide = (l) => Math.ceil(Math.max(0, ...l.map((s) => s.length)) * 7.3), L = wide(items.map((x) => x.name)) + 14, R = wide(texts) + 12, v = items.map((x) => x.v), max = Math.max(0, ...v), min = Math.min(0, ...v), k = Math.max(40, w - L - R) / (max - min || 1), zero = L - min * k;
  return wrap(w, Math.max(1, items.length * step), label, items.map((x, i) => {
    const y = i * step + 5, h = step - 11, long = Math.abs(x.v) * k, a = x.v < 0 ? zero - long : zero;
    return `<rect class="fond" x="${L}" y="${fixed(y)}" width="${fixed((max - min || 1) * k)}" height="${h}" rx="3"/>` + (x.v ? `<rect class="b ${x.v < 0 ? "m" : "p"}" x="${fixed(a)}" y="${fixed(y)}" width="${fixed(Math.max(2, long))}" height="${h}" fill="${x.v < 0 ? C.down : C.up}"/>` : "")
      + text(0, y + h / 2 + 4, x.name, "start", `class="fort"`) + text((x.v > 0 ? zero + long : zero) + 7, y + h / 2 + 4, texts[i], "start", `class="fort"`) + `<rect class="touche" x="0" y="${i * step}" width="${w}" height="${step}" data-tip="${esc(x.tip ?? `${x.name} : ${texts[i]}`)}"/>`;
  }).join("") + (min < 0 ? `<line class="ax" x1="${fixed(zero)}" x2="${fixed(zero)}" y1="0" y2="${items.length * step}"/>` : ""));
}

/** Anneau : une part d'un tout, avec un grand texte au milieu et un petit dessous. */
export function ring({ part, label, big = "", small = "", size = 136, color = C.gold }) {
  const m = size / 2, r = m - 9, all = 2 * Math.PI * r, on = Math.max(0, Math.min(1, part || 0)) * all, arc = `cx="${m}" cy="${m}" r="${fixed(r)}" fill="none" stroke-width="13"`;
  return wrap(size, size, label, `<circle ${arc} stroke="#1f1e2b"/><circle ${arc} stroke="${color}" stroke-dasharray="${fixed(on)} ${fixed(all)}" transform="rotate(-90 ${m} ${m})"/>${text(m, m + 4, big, "middle", `class="grosse"`)}${text(m, m + 21, small, "middle")}`);
}

/** Courbes. `series` = { name, color, v: [nombre ou null], dash, wide }, une valeur par position. `at` = [position, texte] sous l'axe. */
export function lines({ w, h, series, at, tip, label, unit = "", zero = false }) {
  const n = Math.max(...series.map((s) => s.v.length)), all = series.flatMap((s) => s.v).filter((x) => x !== null && x !== undefined), T = 10, B = 22;
  let lo = Math.min(...all, ...(zero ? [0] : [])), hi = Math.max(...all, ...(zero ? [0] : []));
  const pad = (hi - lo) * 0.08 || 1; lo -= pad; hi += pad;
  const { at: marks, L } = scale(lo, hi, unit), W = w - L - 10, X = (i) => L + (n > 1 ? (i / (n - 1)) * W : W / 2), Y = (x) => T + ((hi - x) / (hi - lo)) * (h - T - B), cell = W / Math.max(1, n - 1);
  const path = (v) => { let up = false; return v.map((x, i) => { if (x === null || x === undefined) { up = false; return ""; } const p = `${up ? "L" : "M"}${fixed(X(i))} ${fixed(Y(x))}`; up = true; return p; }).join(""); };
  return wrap(w, h, label, marks.map(([x, s]) => `<line class="gr" x1="${L}" x2="${w - 10}" y1="${fixed(Y(x))}" y2="${fixed(Y(x))}"/>${text(L - 6, Y(x) + 4, s, "end")}`).join("")
    + (lo < 0 && hi > 0 ? `<line class="ax" x1="${L}" x2="${w - 10}" y1="${fixed(Y(0))}" y2="${fixed(Y(0))}"/>` : "")
    + spaced(at, X).map(([i, s]) => under(X(i), w, h, s)).join("")
    + series.map((s) => `<path class="ln" d="${path(s.v)}" stroke="${s.color}" stroke-width="${s.wide ?? 2}"${s.dash ? ` stroke-dasharray="${s.dash}"` : ""}/>`).join("")
    + series.filter((s) => s.end).map((s) => { const i = s.v.findLastIndex((x) => x !== null && x !== undefined); return i < 0 ? "" : `<circle cx="${fixed(X(i))}" cy="${fixed(Y(s.v[i]))}" r="4" fill="${s.color}" stroke="${C.card}" stroke-width="2"/>`; }).join("")
    + Array.from({ length: n }, (_, i) => `<rect class="touche" x="${fixed(X(i) - cell / 2)}" y="0" width="${fixed(cell)}" height="${h - B}" data-tip="${esc(tip(i))}"/><line class="vise" x1="${fixed(X(i))}" x2="${fixed(X(i))}" y1="${T}" y2="${h - B}"/>`).join(""));
}

/** Répartition des journées, avec la courbe « normale » de même moyenne et de même écart type. */
export function histogram({ w, h, d, label }) {
  const L = 40, T = 22, B = 22, W = w - L - 8, n = d.bins.length, normal = (x) => (d.n * d.width * Math.exp(-((x - d.mean) ** 2) / (2 * d.sd ** 2))) / (d.sd * Math.sqrt(2 * Math.PI)), top = Math.max(...d.bins, normal(d.mean)) * 1.06, X = (x) => L + ((x - d.from) / (d.width * n)) * W, Y = (v) => T + (1 - v / top) * (h - T - B), bw = W / n, seen = Math.max(d.from, Math.min(d.from + d.width * n, d.last)), name = `dernière journée ${signed(d.last, 2, " %")}`, marks = ticks(d.from, d.from + d.width * n, 6);
  return wrap(w, h, label, ticks(0, top, 4).map((v) => `<line class="gr" x1="${L}" x2="${w - 8}" y1="${fixed(Y(v))}" y2="${fixed(Y(v))}"/>${text(L - 6, Y(v) + 4, num(v, 0), "end")}`).join("")
    + d.bins.map((v, i) => { const x = d.from + i * d.width, a = `${num(x, 1)} à ${num(x + d.width, 1)} %`; return `<rect x="${fixed(X(x) + 0.5)}" y="${fixed(Y(v))}" width="${fixed(Math.max(1, bw - 1))}" height="${fixed(Y(0) - Y(v))}" fill="${C.blue}"/><rect class="touche" x="${fixed(X(x))}" y="${T}" width="${fixed(bw)}" height="${h - T - B}" data-tip="${esc(`${i === 0 ? `moins de ${num(x + d.width, 1)} %` : i === n - 1 ? `plus de ${num(x, 1)} %` : a}\n${v} journée${v > 1 ? "s" : ""}, ${num(normal(x + d.width / 2), 1)} pour une courbe normale`)}"/>`; }).join("")
    + `<path class="ln" d="${Array.from({ length: 121 }, (_, i) => { const x = d.from + (d.width * n * i) / 120; return `${i ? "L" : "M"}${fixed(X(x))} ${fixed(Y(normal(x)))}`; }).join("")}" stroke="#f3f1ff" stroke-width="1.8" pointer-events="none"/>`
    + `<line x1="${fixed(X(seen))}" x2="${fixed(X(seen))}" y1="${T - 6}" y2="${h - B}" stroke="${C.warn}" stroke-dasharray="3 3" pointer-events="none"/>${text(Math.max(2, Math.min(w - 4 - 6.4 * name.length, X(seen) + 6)), T - 8, name, "start", `style="fill:${C.ink}"`)}`
    + marks.map((x) => under(X(x), w, h, `${num(x, exact(marks))} %`)).join("")
    + `<line class="ax" x1="${L}" x2="${w - 8}" y1="${fixed(Y(0))}" y2="${fixed(Y(0))}"/>`);
}
export function spark(v, color = C.violet, w = 92, h = 24) {
  const lo = Math.min(...v), hi = Math.max(...v), p = v.map((x, i) => `${i ? "L" : "M"}${fixed(2 + (i / (v.length - 1)) * (w - 6))} ${fixed(3 + ((hi - x) / (hi - lo || 1)) * (h - 6))}`).join("");
  return `<svg class="mini" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true"><path class="ln" d="${p}" stroke="${color}" stroke-width="1.5"/></svg>`;
}
/** Fond d'une case : plus le chiffre est grand, plus la couleur est forte. Le chiffre reste toujours écrit. */
export const tint = (v, max, up = "61,220,132", down = "255,93,108") => (v === null ? "" : `background:rgba(${v >= 0 ? up : down},${(0.06 + 0.44 * Math.min(1, Math.abs(v) / max)).toFixed(2)})`);

const RAMP = [[42, 79, 208], [79, 125, 255], [155, 123, 255], [224, 112, 208], [255, 154, 168]];
const ramp = (t, light) => { const x = Math.max(0, Math.min(0.9999, t)) * (RAMP.length - 1), i = Math.floor(x), f = x - i; return `rgb(${RAMP[i].map((a, k) => Math.round(Math.min(255, (a + (RAMP[i + 1][k] - a) * f) * light))).join()})`; };
/** Surface en 3D, à tourner à la souris ou au doigt. Contenu : { rows, xs, ys, xTitle, yTitle, label, note(i, j) }, en %, une ligne par `ys`. */
export function surface(host) {
  host.classList.add("graphe"); host.innerHTML = `<canvas tabindex="0" role="img"></canvas><div class="infobulle" hidden></div>`;
  const cv = host.firstChild, tip = host.lastChild;
  let d = null, yaw = 0.72, tilt = 0.5, grab = null, seen = [], near = -1;
  function draw() {
    const { g, w, h } = sheet(cv); if (!d) return;
    const n = d.rows.length, m = d.rows[0].length, flat = d.rows.flat(), lo = Math.min(...flat), hi = Math.max(...flat), [cs, sn, ct, st] = [Math.cos(yaw), Math.sin(yaw), Math.cos(tilt), Math.sin(tilt)];
    // Le socle tourne dans un cercle de rayon √2 : la taille choisie tient dans le cadre quel que soit l'angle.
    const deep = Math.SQRT2 * st, s = Math.min((w - 120) / (2 * Math.SQRT2), (h - 52) / (2 * deep + ct)), wide = Math.max(1, Math.min(1.4, (w - 120) / (2 * Math.SQRT2 * s))), cx = w / 2 + 8, cy = 10 + s * (deep + ct);
    const P = (x, y, z) => { const a = x * cs - y * sn, b = x * sn + y * cs; return [cx + s * wide * a, cy + s * b * st - s * z * ct, b]; }, Z = (v) => 0.12 + (0.86 * (v - lo)) / (hi - lo || 1), gx = (j) => (2 * j) / (m - 1) - 1, gy = (i) => (2 * i) / (n - 1) - 1;
    g.font = `10.5px ${MONO}`; g.textBaseline = "middle";
    const seg = (a, b, color) => { g.strokeStyle = color; g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke(); };
    for (let k = 0; k <= 4; k++) { const t = k / 2 - 1; seg(P(t, -1, 0), P(t, 1, 0), "#24233a"); seg(P(-1, t, 0), P(1, t, 0), "#24233a"); }
    // Quatre petites facettes par case, de la plus loin à la plus proche, éclairées selon leur pente.
    const F = 4, at = (u, v) => { const i = Math.min(n - 2, Math.floor(u)), j = Math.min(m - 2, Math.floor(v)), a = u - i, b = v - j, r = d.rows; return (r[i][j] * (1 - b) + r[i][j + 1] * b) * (1 - a) + (r[i + 1][j] * (1 - b) + r[i + 1][j + 1] * b) * a; }, tiles = [];
    for (let i = 0; i < (n - 1) * F; i++) for (let j = 0; j < (m - 1) * F; j++) {
      const q = [[i, j], [i, j + 1], [i + 1, j + 1], [i + 1, j]].map(([a, b]) => { const v = at(a / F, b / F); return { v, p: P(gx(b / F), gy(a / F), Z(v)) }; }), dx = Z(q[1].v) - Z(q[0].v), dy = Z(q[3].v) - Z(q[0].v);
      tiles.push({ q, far: q.reduce((a, x) => a + x.p[2], 0), t: (q[0].v + q[2].v - 2 * lo) / (2 * (hi - lo || 1)), light: Math.max(0.72, Math.min(1.12, 0.95 - 1.6 * dx + 1.2 * dy)) });
    }
    for (const { q, t, light } of tiles.sort((a, b) => a.far - b.far)) { g.fillStyle = g.strokeStyle = ramp(t, light); g.lineWidth = 0.7; g.beginPath(); q.forEach(({ p }, k) => (k ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]))); g.closePath(); g.fill(); g.stroke(); }
    g.lineWidth = 1; g.fillStyle = C.mut;
    // Les noms vont sur les deux bords les plus proches de l'œil, la hauteur sur le coin le plus à gauche.
    const ex = cs > 0 ? 1 : -1, ey = sn > 0 ? 1 : -1, put = (p, q, s) => { const dx = p[0] - q[0], dy = p[1] - q[1], l = Math.hypot(dx, dy) || 1; g.textAlign = dx / l > 0.35 ? "left" : dx / l < -0.35 ? "right" : "center"; g.fillText(s, p[0] + (dx / l) * 9, p[1] + (dy / l) * 11 + 3); };
    const few = (l, k) => l.map((_, i) => i).filter((i) => i % Math.ceil(l.length / k) === 0);
    for (const j of few(d.xs, 5)) put(P(gx(j), ex, 0), P(gx(j), ex * 0.7, 0), d.xs[j]);
    for (const i of few(d.ys, 5)) put(P(ey, gy(i), 0), P(ey * 0.7, gy(i), 0), d.ys[i]);
    const [ax, ay] = [[-1, -1], [-1, 1], [1, 1], [1, -1]].sort((a, b) => P(...a, 0)[0] - P(...b, 0)[0])[0], foot = P(ax, ay, 0), top = P(ax, ay, 1);
    seg(foot, top, C.axis); g.textAlign = "right"; g.fillStyle = C.mut;
    const marks = ticks(lo, hi, 5);
    for (const v of marks) { const p = P(ax, ay, Z(v)); seg(p, [p[0] - 4, p[1]], C.axis); g.fillText(`${num(v, exact(marks))} %`, p[0] - 8, p[1]); }
    g.textAlign = "left"; g.fillText(`${d.xTitle}, ${d.yTitle}`, 8, h - 10);
    seen = d.rows.flatMap((r, i) => r.map((v, j) => ({ i, j, p: P(gx(j), gy(i), Z(v)) })));
    if (near >= 0 && seen[near]) {
      const { i, j, p } = seen[near]; seg(p, P(gx(j), gy(i), 0), C.ink); g.fillStyle = "#fff"; g.strokeStyle = C.bg; g.lineWidth = 2; g.beginPath(); g.arc(p[0], p[1], 4.5, 0, 7); g.fill(); g.stroke();
      tip.textContent = d.note(i, j); tip.hidden = false; tip.style.left = `${Math.max(4, Math.min(w - tip.offsetWidth - 4, p[0] + 12))}px`; tip.style.top = `${Math.max(4, p[1] - tip.offsetHeight - 10)}px`;
    } else tip.hidden = true;
  }
  const pick = (e) => { let best = -1, far = 26 ** 2; seen.forEach(({ p }, k) => { const q = (p[0] - e.offsetX) ** 2 + (p[1] - e.offsetY) ** 2; if (q < far) { far = q; best = k; } }); near = best; draw(); };
  const turn = (a, b) => { yaw += a; tilt = Math.max(0.15, Math.min(1.25, tilt + b)); near = -1; draw(); };
  cv.onpointerdown = (e) => { grab = [e.offsetX, e.offsetY]; cv.setPointerCapture(e.pointerId); };
  cv.onpointermove = (e) => { if (!grab) return pick(e); turn(-(e.offsetX - grab[0]) / 140, (e.offsetY - grab[1]) / 200); grab = [e.offsetX, e.offsetY]; };
  cv.onpointerup = cv.onpointercancel = (e) => { grab = null; pick(e); }; cv.onpointerleave = () => { near = -1; draw(); };
  cv.onkeydown = (e) => { const k = { ArrowLeft: [0.12, 0], ArrowRight: [-0.12, 0], ArrowUp: [0, -0.08], ArrowDown: [0, 0.08] }[e.key]; if (k) { e.preventDefault(); turn(...k); } };
  return { set(next) { d = next; near = -1; cv.setAttribute("aria-label", `${next.label}. Flèches pour tourner.`); draw(); }, clear() { d = null; near = -1; seen = []; tip.hidden = true; draw(); }, draw };
}
