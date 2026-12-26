/** Écran « Globe » : les pays cités dans l'actualité, sur un globe à faire tourner ou sur une carte. */
import { ago, arrow, C, cls, coin, day, esc, flag, get, hm, html, newsList, num, sheet, signed } from "./base.js";

const RAD = Math.PI / 180, TILT = 62, MIN = 60_000;
/** Rouge plus vif = pays plus cité. */
const HEAT = ["#64264a", "#862a48", "#a62f48", "#c43549", "#e03f4f"], heatOf = (n, max) => HEAT[Math.min(4, Math.floor((4.99 * Math.sqrt(n)) / Math.sqrt(max)))];
const LAND = "#453789", EDGE = "#9a89ee";
/** Marchés que les annonces d'un pays bougent le plus. */
const TOUCHES = { US: "tous tes marchés", EU: "EUR/USD", DE: "EUR/USD", FR: "EUR/USD", GB: "GBP/USD", JP: "USD/JPY", CN: "pétrole, or" };
const FIGURES = [["croissance", "Croissance"], ["inflation", "Inflation"], ["chomage", "Chômage"], ["echanges", "Échanges / PIB"]];

/** Projection « Natural Earth » pour la carte à plat, et son inverse. */
const flatY = (p) => p * (1.007226 + p ** 2 * (0.015085 + p ** 4 * (-0.044475 + 0.028874 * p ** 2 - 0.005916 * p ** 4))), flatK = (p) => 0.8707 + p ** 2 * (-0.131979 + p ** 2 * (-0.013791 + p ** 6 * (0.003971 - 0.001529 * p ** 2)));
const inside = (l, x, y) => { let yes = false; for (let i = 0, j = l.length - 2; i < l.length; j = i, i += 2) if (l[i + 1] > y !== l[j + 1] > y && x < ((l[j] - l[i]) * (y - l[i + 1])) / (l[j + 1] - l[i + 1]) + l[i]) yes = !yes; return yes; };
const unit = (lon, lat) => { const c = Math.cos(lat * RAD); return [c * Math.cos(lon * RAD), c * Math.sin(lon * RAD), Math.sin(lat * RAD)]; };
const turnTo = (a, b) => { const d = b - a; return d > Math.PI ? d - 2 * Math.PI : d < -Math.PI ? d + 2 * Math.PI : d; };

/** Prépare les contours : points ajoutés sur les longs traits, pour qu'ils suivent la courbure. */
function prepare(world) {
  return Object.entries(world).map(([code, { c, p }]) => ({
    code, center: c, at: unit(...c), flat: p.map((l) => l.map((x) => x / 10)),
    rings: p.map((l) => {
      const out = [];
      for (let i = 0; i < l.length - 2; i += 2) {
        const [a, b, x, y] = [l[i] / 10, l[i + 1] / 10, l[i + 2] / 10, l[i + 3] / 10], n = Math.max(1, Math.ceil(Math.hypot(x - a, y - b) / 3)), seam = Math.abs(a) > 179.8 && Math.abs(x) > 179.8 ? 1 : 0;
        for (let k = 0; k < n; k++) out.push(...unit(a + ((x - a) * k) / n, b + ((y - b) * k) / n), seam);
      }
      return Float64Array.from(out); // x, y, z, et 1 si le trait suivant est la couture de la carte à 180°
    }),
  }));
}

function planet(cv, tip, on) {
  let lands = [], cited = new Map(), links = [], max = 1, lon = 12, lat = 24, mode = "globe", hover = null, pinned = null, grab = null, goal = null, rested = 0, last = 0, frame = 0, visible = false, dirty = true, version = 0, flatAt = "", flatPaths = null, shapes = null;
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches, byCode = (c) => lands.find((x) => x.code === c);
  const size = () => { const w = cv.clientWidth, h = cv.clientHeight; return mode === "globe" ? { w, h, x: w / 2, y: h / 2, R: Math.max(60, Math.min(w, h) / 2 - Math.min(44, h * 0.09)) } : { w, h, x: w / 2, y: h * 0.54, R: Math.min(w / 5.55, h / 2.75) }; };

  /** Trace un pays sur le globe. Les morceaux passés derrière suivent le bord, au lieu de couper à travers. */
  function trace(path, edges, ring, m, { x, y, R }) {
    const n = ring.length / 4, X = (i) => ring[4 * i] * m[0] + ring[4 * i + 1] * m[1], Q = (i) => ring[4 * i] * m[1] * -1 + ring[4 * i + 1] * m[0], pts = new Array(n);
    let seen = 0, start = -1;
    for (let i = 0; i < n; i++) { const q = X(i), z = m[3] * ring[4 * i + 2] + m[2] * q; pts[i] = [Q(i), m[2] * ring[4 * i + 2] - m[3] * q, z]; if (z >= 0) seen++; }
    if (!seen) return;
    const S = (p) => [x + R * p[0], y - R * p[1]];
    if (seen === n) { pts.forEach((p, i) => { const [a, b] = S(p); i ? path.lineTo(a, b) : path.moveTo(a, b); i && !ring[4 * (i - 1) + 3] ? edges.lineTo(a, b) : edges.moveTo(a, b); }); path.closePath(); if (!ring[4 * (n - 1) + 3]) edges.lineTo(...S(pts[0])); return; }
    for (let i = 0; i < n && start < 0; i++) if (pts[i][2] >= 0 && pts[(i + n - 1) % n][2] < 0) start = i;
    const rim = (a, b) => { const t = a[2] / (a[2] - b[2]), u = a[0] + (b[0] - a[0]) * t, v = a[1] + (b[1] - a[1]) * t, l = Math.hypot(u, v) || 1; return [u / l, v / l]; };
    let out = null, turned = 0, angle = 0;
    const first = rim(pts[(start + n - 1) % n], pts[start]); path.moveTo(...S(first)); edges.moveTo(...S(first));
    for (let k = 0; k < n; k++) {
      const i = (start + k) % n, p = pts[i], next = pts[(i + 1) % n];
      if (p[2] >= 0) {
        path.lineTo(...S(p)); edges.lineTo(...S(p)); if (ring[4 * i + 3]) edges.moveTo(...S(next));
        if (next[2] < 0) { const e = rim(p, next); path.lineTo(...S(e)); if (!ring[4 * i + 3]) edges.lineTo(...S(e)); out = Math.atan2(e[1], e[0]); angle = out; turned = 0; }
      } else {
        const a = Math.atan2(p[1], p[0]); turned += turnTo(angle, a); angle = a;
        if (next[2] >= 0) { const e = rim(p, next), b = Math.atan2(e[1], e[0]); turned += turnTo(angle, b); path.arc(x, y, R, -out, -(out + turned), turned > 0); edges.moveTo(...S(e)); }
      }
    }
    path.closePath();
  }
  const turn = () => { const [a, b] = [lon * RAD, lat * RAD]; return [Math.cos(a), Math.sin(a), Math.cos(b), Math.sin(b)]; };
  const spot = (v, m) => { const q = v[0] * m[0] + v[1] * m[1]; return [v[1] * m[0] - v[0] * m[1], m[2] * v[2] - m[3] * q, m[3] * v[2] + m[2] * q]; };
  const plane = (a, b, s) => [s.x + s.R * a * RAD * flatK(b * RAD), s.y - s.R * flatY(b * RAD)];

  /** Contours à l'écran, rangés par couleur. Refaits seulement quand le globe tourne ou que les pays choisis changent. */
  function outlines(s, m, globe) {
    const { w, h } = s, groups = new Map(), edges = new Path2D(), warm = new Path2D(), special = new Path2D(), path = (color) => { if (!groups.has(color)) groups.set(color, new Path2D()); return groups.get(color); };
    if (!globe && flatAt !== `${w} ${h}`) { flatAt = `${w} ${h}`; flatPaths = new Map(lands.map((l) => { const p = new Path2D(); for (const r of l.flat) { for (let i = 0; i < r.length; i += 2) { const q = plane(r[i], r[i + 1], s); i ? p.lineTo(...q) : p.moveTo(...q); } p.closePath(); } return [l.code, p]; })); }
    for (const l of lands) {
      const n = cited.get(l.code) ?? 0, chosen = l.code === pinned || l.code === hover, fill = path(chosen ? "#7c5cff" : n ? heatOf(n, max) : LAND), edge = chosen ? special : n ? warm : edges;
      if (globe) for (const r of l.rings) trace(fill, edge, r, m, s); else { fill.addPath(flatPaths.get(l.code)); edge.addPath(flatPaths.get(l.code)); }
    }
    return { groups, edges, warm, special };
  }
  function draw(now) {
    const { g } = sheet(cv), s = size(), { x, y, R, w, h } = s, m = turn(), globe = mode === "globe";
    if (globe) {
      const halo = g.createRadialGradient(x, y, R * 0.96, x, y, R * 1.2);
      halo.addColorStop(0, "rgba(108,76,255,.62)"); halo.addColorStop(0.35, "rgba(98,66,240,.22)"); halo.addColorStop(1, "rgba(98,66,240,0)");
      g.fillStyle = halo; g.beginPath(); g.arc(x, y, R * 1.2, 0, 7); g.fill();
      const sea = g.createRadialGradient(x - R * 0.35, y - R * 0.4, R * 0.1, x, y, R); sea.addColorStop(0, "#1b1734"); sea.addColorStop(1, "#0c0a18"); g.fillStyle = sea; g.beginPath(); g.arc(x, y, R, 0, 7); g.fill();
    }
    const key = `${lon.toFixed(2)} ${lat.toFixed(2)} ${w} ${h} ${mode} ${hover} ${pinned} ${version}`;
    if (shapes?.key !== key) shapes = { key, ...outlines(s, m, globe) };
    const { groups, edges, warm, special } = shapes;
    for (const [color, p] of groups) { g.globalAlpha = globe ? 1 : color === LAND ? 0.32 : 0.75; g.fillStyle = color; g.fill(p); }
    g.globalAlpha = 1; g.lineJoin = "round"; g.lineWidth = globe ? 0.6 : 0.9; g.strokeStyle = EDGE; g.globalAlpha = globe ? 0.55 : 0.8; g.stroke(edges); g.globalAlpha = 0.9; g.strokeStyle = "#ff8b95"; g.stroke(warm); g.globalAlpha = 1; g.lineWidth = 1.6; g.strokeStyle = "#e4dcff"; g.stroke(special);
    if (globe) { const rim = g.createLinearGradient(x - R, y - R, x + R, y + R); rim.addColorStop(0, "rgba(176,160,255,.95)"); rim.addColorStop(0.55, "rgba(124,92,255,.45)"); rim.addColorStop(1, "rgba(124,92,255,.12)"); g.strokeStyle = rim; g.lineWidth = 1.6; g.beginPath(); g.arc(x, y, R, 0, 7); g.stroke(); }

    // Traits entre deux pays cités dans le même titre, avec une lueur qui les parcourt.
    links.forEach(({ a, b }, k) => {
      const A = byCode(a), B = byCode(b); if (!A || !B) return;
      const pts = [], N = 40;
      if (globe) {
        const c = Math.max(-1, Math.min(1, A.at[0] * B.at[0] + A.at[1] * B.at[1] + A.at[2] * B.at[2])), o = Math.acos(c); if (o < 0.02) return;
        for (let i = 0; i <= N; i++) { const t = i / N, u = Math.sin((1 - t) * o) / Math.sin(o), v = Math.sin(t * o) / Math.sin(o), up = 1 + Math.min(0.14, 0.03 + 0.06 * o) * Math.sin(Math.PI * t), q = spot([0, 1, 2].map((j) => (u * A.at[j] + v * B.at[j]) * up), m); pts.push(q[2] > 0 || Math.hypot(q[0], q[1]) > 1 ? [x + R * q[0], y - R * q[1]] : null); }
      } else { const p = plane(...A.center, s), q = plane(...B.center, s), lift = Math.min(h * 0.3, Math.hypot(p[0] - q[0], p[1] - q[1]) * 0.28); for (let i = 0; i <= N; i++) { const t = i / N; pts.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t - lift * 4 * t * (1 - t)]); } }
      const stroke = (from, to, color, lw, dash = []) => { g.strokeStyle = color; g.lineWidth = lw; g.setLineDash(dash); g.beginPath(); let up = false; for (let i = Math.max(0, from); i <= Math.min(N, to); i++) { if (!pts[i]) { up = false; continue; } up ? g.lineTo(...pts[i]) : g.moveTo(...pts[i]); up = true; } g.stroke(); g.setLineDash([]); };
      stroke(0, N, "rgba(255,93,108,.6)", 1.1, globe ? [] : [3, 4]);
      if (!still) { const t = ((now / 2600 + k * 0.37) % 1.25) * N; stroke(Math.floor(t - 6), Math.floor(t), "#ffd2d6", 1.8); }
    });
    // Points sur les capitales des pays cités. Les 3 premiers battent doucement.
    [...cited].forEach(([code, n], k) => {
      const l = byCode(code); if (!l) return;
      const q = spot(l.at, m); if (globe && q[2] < 0.02) return;
      const [a, b] = globe ? [x + R * q[0], y - R * q[1]] : plane(...l.center, s), r = 2 + 2.2 * Math.sqrt(n / max);
      if (k < 3 && !still) { const t = (now / 1700 + k / 3) % 1; g.strokeStyle = `rgba(255,120,132,${(0.7 * (1 - t)).toFixed(2)})`; g.lineWidth = 1.4; g.beginPath(); g.arc(a, b, r + 13 * t, 0, 7); g.stroke(); }
      g.fillStyle = "#ff7280"; g.strokeStyle = "#2a0b13"; g.lineWidth = 1; g.beginPath(); g.arc(a, b, r, 0, 7); g.fill(); g.stroke();
    });
  }
  /** Pays sous le pointeur. */
  function under(px, py) {
    const s = size(); let a, b;
    if (mode === "globe") {
      const u = (px - s.x) / s.R, v = (s.y - py) / s.R, q = u * u + v * v; if (q > 1) return null;
      const z = Math.sqrt(1 - q), m = turn(), k = m[2] * z - m[3] * v;
      b = Math.asin(m[3] * z + m[2] * v) / RAD; a = lon + Math.atan2(u, k) / RAD; a = ((((a + 180) % 360) + 360) % 360) - 180;
    } else { const v = (s.y - py) / s.R; let p = v; for (let i = 0; i < 8; i++) p -= (flatY(p) - v) / 1.05; b = p / RAD; a = (px - s.x) / s.R / flatK(p) / RAD; if (Math.abs(a) > 180 || Math.abs(b) > 90) return null; }
    return lands.findLast((l) => l.flat.some((r) => inside(r, a, b)))?.code ?? null;
  }
  /** 30 images par seconde au plus, et aucune quand rien ne bouge ou que l'écran est caché. */
  function loop(now) {
    frame = requestAnimationFrame(loop);
    if (now - last < 32) return;
    const dt = Math.min(100, now - last); last = now;
    if (goal) { const d = ((goal[0] - lon + 540) % 360) - 180, e = goal[1] - lat, k = Math.min(1, dt / 220); lon += d * k; lat += e * k; if (Math.abs(d) + Math.abs(e) < 0.3) goal = null; }
    else if (mode === "globe" && !still && !grab && !hover && !pinned && now - rested > 2500) lon += dt * 0.004;
    // Sans animation demandée, on ne redessine que si quelque chose a changé.
    if (still && !goal && !grab && !dirty) return;
    dirty = false; draw(now);
  }
  const paint = () => { dirty = true; if (visible && lands.length) draw(performance.now()); };
  const look = (code) => { if (hover === code) return; hover = code; dirty = true; cv.style.cursor = code ? "pointer" : "grab"; on.hover(code); };
  const say = (e) => { const n = cited.get(hover) ?? 0; tip.hidden = !hover; if (!hover) return; tip.textContent = `${on.name(hover)}\n${n ? `${n} titre${n > 1 ? "s" : ""} en ce moment` : "aucun titre en ce moment"}`; tip.style.left = `${Math.min(cv.clientWidth - tip.offsetWidth - 6, e.offsetX + 14)}px`; tip.style.top = `${Math.max(4, e.offsetY - 46)}px`; };
  cv.onpointerdown = (e) => { if (e.button) return; grab = { x: e.offsetX, y: e.offsetY, lon, lat, moved: false }; goal = null; cv.setPointerCapture(e.pointerId); };
  cv.onpointermove = (e) => {
    if (!grab) { look(under(e.offsetX, e.offsetY)); return say(e); }
    const dx = e.offsetX - grab.x, dy = e.offsetY - grab.y;
    if (!grab.moved && Math.hypot(dx, dy) < 5) return;
    grab.moved = true; tip.hidden = true;
    if (mode === "globe") { const k = 58 / size().R; lon = grab.lon - dx * k; lat = Math.max(-TILT, Math.min(TILT, grab.lat + dy * k)); }
  };
  cv.onpointerup = cv.onpointercancel = (e) => { const tap = e.type === "pointerup" && grab && !grab.moved; grab = null; rested = performance.now(); if (tap) on.pick(under(e.offsetX, e.offsetY)); };
  cv.onpointerleave = () => { if (!grab) { look(null); tip.hidden = true; } };
  cv.onkeydown = (e) => { const k = { ArrowLeft: [-8, 0], ArrowRight: [8, 0], ArrowUp: [0, 6], ArrowDown: [0, -6] }[e.key]; if (k) { e.preventDefault(); goal = null; dirty = true; rested = performance.now() + 6000; lon += k[0]; lat = Math.max(-TILT, Math.min(TILT, lat + k[1])); } if (e.key === "Escape") on.pick(null); };
  return {
    world(w) { lands = prepare(w); flatAt = ""; version++; dirty = true; },
    news(c, l) { version++; dirty = true; cited = new Map(c.map((x) => [x.code, x.n])); max = Math.max(1, ...cited.values()); links = [...l].sort((a, b) => b.n - a.n).slice(0, 24); if (!pinned && !rested && c[0] && byCode(c[0].code)) goal = [byCode(c[0].code).center[0], 22]; },
    pin(code) { pinned = code; dirty = true; const l = byCode(code); if (l) goal = [l.center[0], Math.max(-40, Math.min(45, l.center[1] * 0.8))]; },
    mode(x) { mode = x; tip.hidden = true; hover = null; paint(); }, show() { visible = true; last = 0; dirty = true; cancelAnimationFrame(frame); frame = requestAnimationFrame(loop); }, hide() { visible = false; cancelAnimationFrame(frame); }, paint,
  };
}

export const globe = {
  id: "globe", name: "Globe", icon: `<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3.6 6 3.6 9s-.6 6-3.6 9c-3-3-3.6-6-3.6-9s.6-6 3.6-9z"/>`,
  start(root) {
    root.innerHTML = `<div class="gauche"><section class="p"><div class="bar"><h2>Mes marchés</h2><span class="sp"></span><small class="mut">sur 24 h</small></div><div data-b="mk"></div></section><section class="p annonces"><div class="bar"><h2>Prochaines annonces</h2><span class="sp"></span><button class="petit" data-b="tout"></button></div><div data-b="ann" class="scroll"></div></section></div>
      <div class="monde"><div class="outils"><span class="choix" data-b="vue"></span><small class="mut">Passe sur un pays pour voir ses titres, clique pour le garder.</small></div><div class="graphe"><canvas tabindex="0" role="img" aria-label="Globe des pays cités dans l'actualité. Flèches pour tourner."></canvas><div class="infobulle" hidden></div></div><div class="cites"><h2>Les plus cités</h2><div data-b="cites"></div></div></div>
      <section class="p droite"><div data-b="pays"></div><div data-b="infos" class="scroll libre"></div></section>`;
    const q = (n) => root.querySelector(`[data-b="${n}"]`), host = root.querySelector(".graphe");
    let S = null, G = null, releases = null, all = false, pinned = null, over = null, view = "globe", seq = 0, names = {}, one = null;
    const name = (c) => names[c] ?? (names[c] = new Intl.DisplayNames("fr", { type: "region" }).of(c) ?? c);
    const map = planet(host.firstElementChild, host.lastElementChild, { name, hover(c) { over = c; if (!pinned) side(); }, pick(c) { location.hash = c && c !== pinned ? `globe/${c}` : "globe"; } });
    const count = (n) => `${n} titre${n > 1 ? "s" : ""}`;
    /** Colonne de droite : le pays gardé, sinon celui sous la souris, sinon le monde. */
    function side() {
      const code = pinned ?? over, mine = G?.news.filter((n) => n.countries.includes(code)) ?? [];
      if (!code) {
        html(q("pays"), `<div class="bar"><h2>À la une dans le monde</h2></div>`);
        return html(q("infos"), G ? newsList(G.news.slice(0, 40), (n) => n.countries.slice(0, 4).map((c) => flag(c, 14)).join(" ") + (n.countries.length ? " " : "")) : `<p class="mut attente">Je charge…</p>`);
      }
      const full = one?.code === code ? one : null, f = full?.figures;
      html(q("pays"), `<div class="bar nom">${flag(code, 26)}<b>${esc(name(code))}</b><span class="sp"></span>${pinned ? `<a class="petit" href="#pays/${code}">Ses chiffres</a><button class="petit" data-b="lache" data-k="lache" aria-label="Revenir au monde">✕</button>` : `<small class="mut">${mine.length ? count(mine.length) : ""}</small>`}</div>${f ? `<div class="quatre">${FIGURES.map(([k, t]) => { const x = f[k]?.at(-1); return `<div><b>${x ? `${num(x[1], 1)} %` : "-"}</b><small class="mut">${t}${x ? ` ${x[0]}` : ""}</small></div>`; }).join("")}</div>` : ""}`);
      const l = full?.news?.length ? full.news : mine;
      html(q("infos"), l.length ? newsList(l) : `<p class="mut attente">${pinned && !full ? "Je cherche les titres…" : "Aucun titre récent sur ce pays."}</p>`);
    }
    async function country(code) { const n = ++seq; one = null; side(); if (!code) return; const d = await get(`/t/pays?code=${code}`); if (n === seq) { one = d; side(); } }
    async function news() {
      G = await get("/t/globe"); map.news(G.cited, G.links); side();
      html(q("cites"), G.cited.slice(0, 10).map((c) => `<a href="#globe/${c.code}" data-k="p${c.code}">${flag(c.code, 14)} ${esc(c.name)} <small>${c.n}</small></a>`).join("") || `<span class="mut">Aucun pays cité pour l'instant.</span>`);
    }
    async function calendar() {
      try { releases = await get("/t/annonces"); agenda(); } catch (e) { if (!releases) html(q("ann"), `<p class="mut">Indisponible pour le moment. Je réessaie tout seul.</p>`); throw e; }
    }
    function agenda() {
      if (!releases) return;
      const now = Date.now(), later = releases.filter((r) => (r.timed ? r.at : r.at + 24 * 60 * MIN) > now), l = later.filter((r) => all || TOUCHES[r.country]);
      q("tout").textContent = all ? "Mes marchés" : `Tout (${later.length})`;
      let was = "";
      const same = (a, b) => a.at === b.at && a.country === b.country && a.name === b.name;
      html(q("ann"), l.filter((r, i) => l.findIndex((x) => same(x, r)) === i).map((r) => { const d = r.timed ? day(r.at, { weekday: "long", day: "numeric", month: "long" }) : new Date(r.at).toLocaleDateString("fr-FR", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" }), title = d === was ? "" : `<h3>${d}</h3>`; was = d; return `${title}<div class="ann" data-tip="${esc(`${r.original}\n${name(r.country)}${TOUCHES[r.country] ? ` : touche ${TOUCHES[r.country]}` : ""}${r.prior ? `\nDernier chiffre : ${r.prior}` : ""}`)}"><time>${r.timed ? hm(r.at) : "journée"}</time>${flag(r.country, 15)}<span>${esc(r.name)}</span></div>`; }).join("") || `<p class="mut">Aucune annonce importante pour tes marchés dans les 12 prochains jours.</p>`);
    }
    const views = () => html(q("vue"), [["globe", "Globe 3D"], ["carte", "Carte 2D"]].map(([k, t]) => `<button data-v="${k}" data-k="v${k}" aria-pressed="${k === view}">${t}</button>`).join(""));
    root.addEventListener("click", (e) => { const v = e.target.closest("[data-v]"); if (v) { view = v.dataset.v; views(); map.mode(view); } if (e.target.closest('[data-b="lache"]')) location.hash = "globe"; if (e.target.closest('[data-b="tout"]')) { all = !all; agenda(); } });
    views(); side();
    void get("/page/monde.json").then((w) => { map.world(w); if (G) map.news(G.cited, G.links); map.pin(pinned); }).catch(() => {});
    return {
      jobs: [[5 * MIN, news], [30 * MIN, calendar], [30_000, agenda]],
      arg(code) { const c = /^[A-Z]{2}$/.test(code) ? code : null; if (c === pinned) return; pinned = c; map.pin(c); country(c).catch(() => {}); },
      shell(s) { S = s; html(q("mk"), `<table>${S.markets.map((m) => `<tr><td><a href="#graphiques/${m.id}" data-k="g${m.id}">${coin(m.id)} ${esc(m.name)}</a></td><td class="n">${m.price === null ? "…" : num(m.price, m.digits)}</td><td class="n ${cls(m.change ?? 0)}">${m.change === null ? "" : `${arrow(m.change)} ${signed(m.change, 2, " %")}`}</td></tr>`).join("")}</table>`); },
      show: () => map.show(), hide: () => map.hide(), resize: () => map.paint(),
    };
  },
};
