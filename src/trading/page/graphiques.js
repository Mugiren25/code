/** Écran « Graphiques » : 1, 2 ou 4 graphiques, repères à cocher, dessins, et gros ordres des cryptos. */
import { $, C, coin, cls, esc, get, hm, html, MONO, num, panel, sheet, signed, store, when } from "./base.js";
import { candleChart, FRAMES, SIZES, ticks } from "./graphe.js";

const HOUR = 3_600_000, DAY = 24 * HOUR, MIN = 60_000, CRYPTOS = ["btc", "eth", "sol"];
/** Repères : clé, nom, couleur, et ce que ça veut dire. */
const MARKS = [
  ["m50", "Moyenne 50", C.blue, "Prix moyen des 50 dernières bougies. Au-dessus, la tendance courte monte."],
  ["m200", "Moyenne 200", C.amber, "Prix moyen des 200 dernières bougies. C'est la tendance de fond."],
  ["zone", "Zone échangée", C.acc, "Là où il y a eu le plus d'échanges sur les 120 dernières heures. Absente quand les volumes manquent (forex, cryptos)."],
  ["niveaux", "Niveaux", C.cy, "Plus haut et plus bas d'hier et de la semaine dernière, et ouverture du jour. Beaucoup de traders les surveillent."],
  ["pivots", "Pivots", "#8a89a6", "Niveaux calculés avec les prix d'hier : P au milieu, R1 à R3 au-dessus, S1 à S3 en dessous."],
  ["seances", "Séances", C.warn, "Heures d'ouverture de Tokyo, Londres et New York. Visible jusqu'à 1 h par bougie."],
  ["trous", "Trous", C.pink, "Sauts de prix pas encore refermés, souvent après un week-end."],
  ["vwap", "VWAP", C.pink, "Prix moyen du jour, pondéré par les volumes. Absent quand les volumes manquent. Visible jusqu'à 1 h par bougie."],
  ["elan", "Bougies d'élan", C.gold, "Les signaux du compte rapide, en blanc, avec la ligne à dépasser et la tendance. En 4 h par bougie, et en 1 h pour l'or, l'EUR/USD et les cryptos."],
  ["trades", "Mes trades", "#ffffff", "Trades de tes deux comptes : entrée ▲▼, sortie ■, perte possible en rouge, gain en vert."],
];
const TOOLS = [["", "Se déplacer", "M5 3l5 16 2.5-6.5L19 10z"], ["ligne", "Tracer une ligne", "M4 19L20 5"], ["plat", "Tracer un prix (trait horizontal)", "M3 12h18"], ["zone", "Tracer une zone", "M4 7h16v10H4z"], ["effacer", "Gomme : touche un dessin pour l'effacer", "M5 15l8-9 6 5-7 8H8zM4 20h16"]];
const LAYOUTS = [[1, "M4 5h16v14H4z"], [2, "M4 5h16v14H4zM12 5v14"], [4, "M4 5h16v14H4zM12 5v14M4 12h16"]];
const icon = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;

/** Niveaux du jour, à partir des journées de marché. La dernière est celle en cours. */
export function dayLevels(days, on) {
  const out = [], y = days.at(-2), today = days.at(-1);
  if (!y) return out;
  // Semaine du lundi au dimanche ; une journée commence la veille à 22 h UTC.
  const week = (x) => Math.floor((Math.floor((x.t + 2 * HOUR) / DAY) + 3) / 7), past = days.filter((x) => week(x) === week(today) - 1);
  if (on.has("niveaux")) {
    out.push({ p: y.h, text: "Haut d'hier", color: C.cy }, { p: y.l, text: "Bas d'hier", color: C.cy }, { p: today.o, text: "Ouverture", color: "#8a89a6" });
    if (past.length) out.push({ p: Math.max(...past.map((x) => x.h)), text: "Haut semaine dernière", color: C.violet }, { p: Math.min(...past.map((x) => x.l)), text: "Bas semaine dernière", color: C.violet });
  }
  if (on.has("pivots")) { const p = (y.h + y.l + y.c) / 3, r = y.h - y.l; for (const [text, v] of [["R3", y.h + 2 * (p - y.l)], ["R2", p + r], ["R1", 2 * p - y.l], ["P", p], ["S1", 2 * p - y.h], ["S2", p - r], ["S3", y.l - 2 * (y.h - p)]]) out.push({ p: v, text, color: "#8a89a6", dash: text === "P" ? [] : [6, 5] }); }
  return out;
}
const short = (v) => (v >= 1e6 ? `${num(v / 1e6, 1)}M` : v >= 1e3 ? `${num(v / 1e3, v < 1e4 ? 1 : 0)}k` : num(v, 0));

/** Gros ordres : prix par minute, et un rond par ordre, plus grand quand la somme est plus grande. */
function bubbles(host) {
  host.classList.add("graphe"); host.innerHTML = `<canvas role="img" aria-label="Plus gros ordres de la dernière heure"></canvas><div class="infobulle" hidden></div>`;
  const cv = host.firstChild, tip = host.lastChild; let d = null, digits = 0, seen = [], near = -1;
  function draw() {
    const { g, w, h } = sheet(cv); if (!d) return;
    g.font = `10.5px ${MONO}`; g.textBaseline = "middle";
    const lo = Math.min(...d.minutes.map((m) => m.l)), hi = Math.max(...d.minutes.map((m) => m.h)), pad = (hi - lo) * 0.12 || 1, a = lo - pad, b = hi + pad, R = Math.ceil(g.measureText(num(b, digits)).width) + 14, from = d.minutes[0].t, to = d.minutes.at(-1).t + MIN, X = (t) => 8 + ((t - from) / (to - from)) * (w - R - 16), Y = (p) => 6 + ((b - p) / (b - a)) * (h - 28), bw = Math.max(1.5, ((w - R - 16) / d.minutes.length) * 0.5);
    for (const p of ticks(a, b, 5, 10 ** -digits)) { g.strokeStyle = C.grid; g.beginPath(); g.moveTo(0, Y(p)); g.lineTo(w - R, Y(p)); g.stroke(); g.fillStyle = C.mut; g.fillText(num(p, digits), w - R + 6, Y(p)); }
    g.textAlign = "center"; for (let i = 1; i < 5; i++) { const t = from + ((to - from) * i) / 5; g.fillText(hm(t), X(t), h - 9); } g.textAlign = "left";
    for (const m of d.minutes) { const x = X(m.t + MIN / 2), u = m.c >= m.o; g.strokeStyle = g.fillStyle = u ? "#2f8f7c" : "#6d61b0"; g.beginPath(); g.moveTo(x, Y(m.h)); g.lineTo(x, Y(m.l)); g.stroke(); g.fillRect(x - bw / 2, Y(Math.max(m.o, m.c)), bw, Math.max(1, Math.abs(Y(m.o) - Y(m.c)))); }
    const top = d.big[0]?.value ?? 1; seen = [];
    d.big.forEach((o, i) => { const x = X(o.at), y = Y(o.price), r = 3 + 13 * Math.sqrt(o.value / top); seen.push([x, y, r]); g.fillStyle = o.buy ? "rgba(0,168,136,.28)" : "rgba(152,135,239,.28)"; g.strokeStyle = o.buy ? C.buy : C.sell; g.lineWidth = i === near ? 3 : 1.5; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill(); g.stroke(); });
    g.lineWidth = 1; g.textAlign = "center"; g.fillStyle = C.ink;
    // Sommes des 3 plus gros, sauf si deux textes se touchent : le plus gros garde le sien.
    const named = []; for (const [i, o] of d.big.slice(0, 3).entries()) { const [x, y] = seen[i]; if (named.some(([a, b]) => Math.abs(a - x) < 32 && Math.abs(b - y) < 12)) continue; named.push([x, y]); g.fillText(short(o.value), x, y); }
    g.textAlign = "left";
    const o = d.big[near]; tip.hidden = !o;
    if (o) { tip.textContent = `${o.buy ? "Achat" : "Vente"} de ${num(o.value, 0)} $\nà ${num(o.price, digits)}, ${hm(o.at)}`; const [x, y] = seen[near]; tip.style.left = `${Math.max(4, Math.min(w - tip.offsetWidth - 4, x + 16))}px`; tip.style.top = `${Math.max(4, y - 20)}px`; }
  }
  cv.onpointermove = cv.onpointerdown = (e) => { let best = -1, far = Infinity; seen.forEach(([x, y, r], i) => { const q = Math.hypot(x - e.offsetX, y - e.offsetY); if (q < r + 6 && q < far) { far = q; best = i; } }); if (best !== near) { near = best; draw(); } };
  cv.onpointerleave = () => { near = -1; draw(); };
  return { set(x, k) { d = x; digits = k; near = -1; draw(); }, clear() { d = null; near = -1; tip.hidden = true; draw(); }, draw };
}
/** Volumes vendus et achetés, par prix et par tranche de 5 minutes. */
function footprint(d, digits) {
  const rows = [...new Set(d.cols.flatMap((c) => c.cells.map((x) => x.price)))].sort((a, b) => b - a), max = Math.max(1, ...d.cols.flatMap((c) => c.cells.map((x) => x.sold + x.bought)));
  return `<table class="pied"><tr><th></th>${d.cols.map((c) => `<th>${hm(c.t)}</th>`).join("")}</tr>${rows.map((p) => `<tr><th>${num(p, digits)}</th>${d.cols.map((c) => { const x = c.cells.find((y) => y.price === p); if (!x) return "<td></td>"; const all = x.sold + x.bought, buy = x.bought >= x.sold; return `<td style="background:rgba(${buy ? "0,168,136" : "152,135,239"},${(0.1 + 0.45 * Math.sqrt(all / max)).toFixed(2)})" data-tip="${esc(`${num(p, digits)} à ${num(p + d.step, digits)}, ${hm(c.t)}\nVendu : ${num(x.sold, 0)} $\nAcheté : ${num(x.bought, 0)} $`)}"><i>${short(x.sold)}</i><b>${short(x.bought)}</b></td>`; }).join("")}</tr>`).join("")}</table>`;
}

export const charts = {
  id: "graphiques", name: "Graphiques", icon: `<path d="M7 3v3M7 14v4M17 6v3M17 17v4M4.5 6h5v8h-5zM14.5 9h5v8h-5z"/>`,
  start(root) {
    const known = (l) => (Array.isArray(l) && l.length === 4 && l.every((c) => typeof c?.id === "string" && SIZES[c.frame]) ? l : [["or", "4h"], ["btc", "4h"], ["eurusd", "1h"], ["nasdaq", "4h"]].map(([id, frame]) => ({ id, frame })));
    const places = known(store.get("graphiques", null)), on = new Set(store.get("reperes", ["zone", "niveaux", "elan", "trades"]));
    if (on.delete("type")) on.add("elan"); // repère de l'ancienne version
    let S = null, count = store.get("nombre", 1), flux = store.get("flux", true), tool = "", drawings = store.get("dessins", {}), trades = [], coinId = store.get("crypto", "btc");
    root.innerHTML = `<div class="tete"><h1>Graphiques</h1><span class="choix icones" data-b="n" aria-label="Nombre de graphiques"></span><span class="choix icones" data-b="outils" aria-label="Dessiner"></span><span class="sp"></span><button data-b="flux"></button></div><div class="full choix reperes" data-b="rep"></div><div class="full grille" data-b="grille"></div>`;
    const q = (n) => root.querySelector(`[data-b="${n}"]`), save = () => { store.set("graphiques", places); store.set("reperes", [...on]); store.set("nombre", count); store.set("flux", flux); }, market = (id) => S?.markets.find((m) => m.id === id), scrolls = () => $("ecran").scrollHeight > $("ecran").clientHeight + 4;

    q("grille").innerHTML = places.map((_, i) => `<section class="p cellule" data-i="${i}"><div class="bar"><select aria-label="Marché"></select><b class="prix"></b><i></i><span class="sp"></span><span class="choix"></span></div><div class="graphe"></div><p class="mut note"></p></section>`).join("") + `<section class="p flux" data-b="ordres"><div class="bar"><h2>Gros ordres</h2><small class="mut">dernière heure</small><span class="sp"></span><span class="lg mut"><span><i class="q" style="background:${C.buy}"></i>achats</span><span><i class="q" style="background:${C.sell}"></i>ventes</span></span></div><div class="choix" data-b="crypto"></div><div data-b="quoi"></div><div data-b="bulles" class="bulles"></div><div class="bar" data-b="pt"><h2>Volumes par prix</h2><small class="mut">vendu et acheté, en dollars, par 5 minutes</small></div><div data-b="pied" class="scroll libre"></div><p class="mut aide">Ce détail n'est public que pour les cryptos. Pour l'or, le forex ou le Nasdaq, il faut un abonnement payant.</p></section>`;
    const cells = places.map((place, i) => {
      const el = root.querySelector(`[data-i="${i}"]`), [select, price, move, , frames] = el.firstElementChild.children, note = el.lastElementChild;
      let data = null, days = null, daysAt = 0, seq = 0;
      const chart = candleChart(el.children[1], { wheel: () => !scrolls(), moved: () => text(), drawn(l) { drawings = { ...drawings, [place.id]: l }; store.set("dessins", drawings); all(); bars(); } });
      const key = () => `${place.id} ${place.frame}`;
      function text() {
        const m = market(place.id); if (!m || !data || data.key !== key()) return;
        const missing = [on.has("vwap") && SIZES[place.frame] <= HOUR && !chart.hasVolume() && "VWAP absent : pas de volumes fiables", on.has("zone") && !data.zone && "zone échangée absente : pas de volumes fiables", on.has("elan") && !data.bot && "bougies d'élan : en 4 h, et en 1 h pour l'or, l'EUR/USD et les cryptos", SIZES[place.frame] > HOUR && (on.has("seances") || on.has("vwap")) && "séances et VWAP : jusqu'à 1 h par bougie", on.has("trous") && !chart.hasGaps() && "aucun trou ouvert en ce moment"].filter(Boolean);
        note.textContent = [chart.live() ? (data.live ? `En direct, prix de ${hm(m.at)}` : m.at ? `Marché fermé, dernier prix le ${when(m.at)}` : "") : "Tu regardes le passé (touche Fin pour revenir)", ...missing].filter(Boolean).join(" · ");
      }
      const cell = {
        el, place,
        draw() {
          const m = market(place.id); if (!m || el.hidden) return;
          html(select, S.markets.map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join("")); select.value = place.id;
          price.textContent = m.price === null ? "…" : num(m.price, m.digits); move.textContent = m.change === null ? "" : signed(m.change, 2, " %"); move.className = cls(m.change ?? 0);
          html(frames, FRAMES.map(([k, t]) => `<button data-f="${k}" data-k="${i}${k}" aria-pressed="${k === place.frame}">${t}</button>`).join(""));
          if (!data || data.key !== key()) return chart.wait();
          chart.set({ candles: data.candles, market: m, size: SIZES[place.frame], show: on, trades: trades.filter((t) => t.market === place.id), zone: data.zone, bot: data.bot, levels: days ? dayLevels(days, on) : [], drawings: drawings[place.id] ?? [], label: `Graphique, ${m.name}` });
          text();
        },
        async load() {
          if (el.hidden) return;
          const n = ++seq, k = key(), id = place.id;
          const [d, l] = await Promise.all([get(`/candles?market=${id}&frame=${place.frame}`), (on.has("niveaux") || on.has("pivots")) && Date.now() - daysAt > MIN ? get(`/candles?market=${id}&frame=lent`) : null]);
          if (n !== seq) return;
          if (l) { days = l.candles; daysAt = Date.now(); }
          data = { ...d, key: k }; cell.draw();
        },
        change(next) { if (next.id && next.id !== place.id) { days = null; daysAt = 0; } Object.assign(place, next); chart.reset(); save(); cell.draw(); cell.load().catch(() => {}); if (CRYPTOS.includes(next.id)) follow(next.id); },
        chart,
      };
      select.onchange = () => cell.change({ id: select.value });
      frames.onclick = (e) => { const f = e.target.closest("[data-f]"); if (f) cell.change({ frame: f.dataset.f }); };
      return cell;
    });
    const all = () => cells.forEach((c) => c.draw());

    // --- Gros ordres d'une crypto, à choisir. Mettre une crypto dans un graphique la choisit aussi.
    const flow = bubbles(q("bulles"));
    let flowAt = 0;
    const loadFlow = panel(q("quoi"), () => `/t/ordres?market=${coinId}`, (d, el) => {
      const m = market(coinId), digits = m?.digits ?? 1, share = (100 * d.bought) / (d.bought + d.sold); flow.set(d, digits);
      html(el, `<div class="balance" data-tip="${esc(`Acheté : ${num(d.bought, 0)} $\nVendu : ${num(d.sold, 0)} $`)}"><i style="width:${share}%"></i></div><p class="row mut"><span>achats <b>${num(share, 0)} %</b></span><span>ventes <b>${num(100 - share, 0)} %</b></span></p>`);
      // Les minutes les plus récentes sont à droite : c'est là que le tableau s'ouvre, et qu'il reste.
      const table = q("pied"), end = !table.firstChild || table.scrollLeft + table.clientWidth > table.scrollWidth - 8;
      if (html(table, footprint(d, digits)) && end) table.scrollLeft = table.scrollWidth;
    }, () => { flow.clear(); html(q("pied"), ""); });
    function orders() {
      q("ordres").hidden = !flux; if (!flux) return;
      html(q("crypto"), CRYPTOS.map((c) => `<button data-c="${c}" data-k="c${c}" aria-pressed="${c === coinId}">${coin(c)} ${esc(market(c)?.name ?? c)}</button>`).join(""));
      flowAt = Date.now(); loadFlow().catch(() => {});
    }
    function follow(id) { if (id === coinId) return; coinId = id; store.set("crypto", id); flow.clear(); html(q("pied"), ""); orders(); }

    function bars() {
      html(q("n"), LAYOUTS.map(([n, d]) => `<button data-n="${n}" data-k="n${n}" aria-pressed="${n === count}" aria-label="${n} graphique${n > 1 ? "s" : ""}" data-tip="${n} graphique${n > 1 ? "s" : ""}">${icon(d)}</button>`).join(""));
      const any = places.slice(0, count).some((p) => drawings[p.id]?.length);
      html(q("outils"), TOOLS.map(([k, t, d]) => `<button data-o="${k}" data-k="o${k}" aria-pressed="${k === tool}" aria-label="${esc(t)}" data-tip="${esc(t)}">${icon(d)}</button>`).join("") + (any ? `<button data-o="tout" data-k="otout">Tout effacer</button>` : ""));
      html(q("rep"), MARKS.map(([k, t, c, help]) => `<button data-r="${k}" data-k="r${k}" aria-pressed="${on.has(k)}" data-tip="${esc(help)}"><i style="background:${c}"></i>${t}</button>`).join(""));
      q("flux").textContent = flux ? "Cacher les gros ordres" : "Gros ordres"; q("flux").setAttribute("aria-pressed", flux);
      q("grille").className = `full grille n${count}${flux ? " avec" : ""}`; cells.forEach((c, i) => { c.el.hidden = i >= count; });
    }
    const layout = () => { bars(); orders(); all(); cells.forEach((c) => c.load().catch(() => {})); };
    root.addEventListener("click", (e) => {
      const b = e.target.closest("button"); if (!b) return;
      const { n, o, r, c } = b.dataset;
      if (n) { count = Number(n); save(); layout(); }
      if (o === "tout") { if (confirm("Effacer tous les dessins des graphiques affichés ?")) { for (const p of places.slice(0, count)) delete drawings[p.id]; store.set("dessins", drawings); bars(); all(); } }
      else if (o !== undefined) { tool = o; cells.forEach((x) => x.chart.tool(o || null)); bars(); }
      if (r) { on.has(r) ? on.delete(r) : on.add(r); save(); bars(); all(); if (r === "niveaux" || r === "pivots" || r === "trades") { cells.forEach((x) => x.load().catch(() => {})); if (r === "trades") loadTrades().catch(() => {}); } }
      if (c) follow(c);
      if (b === q("flux")) { flux = !flux; save(); layout(); }
    });
    /** Trades des deux comptes. Ceux du compte lent portent son nom. */
    async function loadTrades() {
      if (!on.has("trades")) return;
      const [a, b] = await Promise.all([get("/state"), get("/lent/state")]);
      trades = [...[...a.open, ...a.closed].filter((t) => t.riskEur > 0), ...[...(b.open ?? []), ...(b.closed ?? [])].map((t) => ({ ...t, who: "lent" }))]; all();
    }
    bars();
    return {
      jobs: [[10_000, () => Promise.all(cells.map((c) => c.load()))], [15_000, loadTrades], [10_000, () => { if (flux && Date.now() - flowAt > 9000) return loadFlow(); }]],
      shell(s) { const first = !S; S = s; all(); if (first) orders(); }, resize() { all(); flow.draw(); },
      /** Marché demandé par un lien. L'adresse est ensuite nettoyée : au rechargement, c'est le dernier choix qui revient. */
      arg(id) { if (!/^[a-z]+$/.test(id)) return; history.replaceState(null, "", "#graphiques"); if (places[0].id !== id && (!S || market(id))) cells[0].change({ id }); },
    };
  },
};
