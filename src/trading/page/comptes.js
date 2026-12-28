/** Ce que partagent les deux comptes fictifs (graphique, trades, boutons), et l'écran « Compte lent ». Le compte rapide est dans rapide.js. */
import { C, cls, coin, esc, eur, get, hm, html, newsList, num, post, signed, when } from "./base.js";
import { bars } from "./courbes.js";
import { candleChart, FRAMES, SIZES } from "./graphe.js";

export const DAY = 86_400_000;
export const none = (text) => `<p class="mut">${text}</p>`;
export const box = (name, title, size, more = "", body = "") => `<section class="p ${size}"><div class="bar"><h2>${title}</h2><span class="sp"></span>${more}</div>${body}<div data-b="${name}"></div></section>`;
export const kpi = (l, v, s, c = "") => `<div class="p kpi"><small>${l}</small><b class="${c}">${v}</b><small>${s}</small></div>`;
export const tile = (l, v, c = "") => `<div><small>${l}</small><b class="${c}">${v}</b></div>`;
export const stopText = (S) => (S.stopped ? `Arrêt complet : −${S.limits.stopPct} % depuis le plus haut` : S.weekHalted ? `Arrêt jusqu'à lundi : −${S.limits.weekLossPct} %` : S.halted ? `Arrêt pour aujourd'hui : −${S.limits.dayLossPct} %` : S.paused ? "En pause" : "");
/** Conditions à remplir avant de parler d'argent réel : [faite, nom, où on en est]. */
export const goals = (L, end) => { const n = L.filter((x) => x[0]).length; return `<p><b class="${n === L.length ? "pos" : ""}">${n === L.length ? `Les ${n} conditions sont remplies.` : `Pas encore : ${n} condition${n > 1 ? "s" : ""} sur ${L.length}.`}</b> <span class="mut">${end}</span></p>` + L.map(([ok, t, v]) => `<div class="item"><div class="row"><span>${ok ? '<b class="pos">✔</b>' : '<b class="mut">○</b>'} ${t}</span><span class="mut">${v}</span></div></div>`).join(""); };

/** Résultat d'un trade en nombre de fois la mise : « +3,4 fois la mise ». */
export const stake = (r) => `${signed(r, 1)} fois la mise`;

/** Où en est un marché, en quelques mots. `held` = le compte y a un trade, `off` = aucun bot de ce compte ne le suit. */
export const where = (m, slow) => (m.problem ? "prix indisponible" : m.held ? (slow ? "acheté" : m.held) : m.off ? "voir compte lent" : m.gap === null ? "chargement" : m.gap <= 0 ? (slow ? "au-dessus de sa ligne" : m.down ? "vente possible" : "achat possible") : `${m.down ? "vente à −" : "achat à +"}${num(m.gap, m.gap < 1 ? 2 : 1)} %`);
/** Pourquoi le graphique d'un marché n'a pas les repères d'un bot. */
export const absent = (frame, id, rules) => { const r = rules.find((x) => x.id === frame); return !r ? "Les bots travaillent en 4 h et en 1 h. " : r.markets.includes(id) ? "" : `Le bot ${r.id === "4h" ? "4 h" : "1 h"} ne suit pas ce marché. `; };
/** Partie commune : marchés, graphique, trades ouverts et actualités. `slow` = compte lent, sur des journées. */
export const deskHtml = (slow) => `<section class="p w8"><div class="marches${slow ? "" : " six"}" data-b="mk"></div><div class="bar"><h2 data-b="titre">Graphique</h2><span class="sp"></span><span class="choix" data-b="tf"></span><span class="choix" data-b="zm"><button data-z="1.55" aria-label="Voir plus de temps" title="Voir plus de temps">−</button><button data-z="0.65" aria-label="Voir de plus près" title="Voir de plus près">+</button></span><button data-b="play" hidden>Rejouer</button><button data-b="back" hidden>Retour au direct</button></div><div class="grand" data-b="graphe"></div><p class="mut note" data-b="note"></p><div class="mut lg" data-b="lg"></div></section>
<section class="p w4 pile"><h2>Trades ouverts</h2><div data-b="open" class="scroll"></div><h2 data-b="nt">Actualités</h2><div data-b="news" class="scroll"></div></section>`;
/** Ce qui fermera ce trade. */
const exitOf = (t) => { const l = t.legs.filter((x) => x.target !== undefined); return l.length ? `objectif ${l.map((x) => num(x.target, t.digits)).join(" / ")}` : `sortie sur une bougie d'élan ${t.dir > 0 ? "rouge" : "verte"}`; };
export function desk(root, slow) {
  const q = (n) => root.querySelector(`[data-b="${n}"]`), frames = slow ? [["lent", "1 jour"], ["1h", "1 h"]] : FRAMES, chart = candleChart(q("graphe"), { moved: () => paint() });
  // Le graphique montre ce que regarde le compte : les bougies d'élan du bot 4 h et du bot 1 h, la ligne d'achat du compte lent, des moyennes ailleurs.
  const views = { means: new Set(["zone", "m50", "m200", "trades"]), bot: new Set(["elan", "trades"]), slow: new Set(["trades"]) }, BOTS = { "4h": SIZES["4h"], "1h": SIZES["1h"] };
  let S = null, sel = "or", frame = slow ? "lent" : "4h", data = null, seq = 0, replay = null, shown = null, timer = null, newsOf = null;
  const key = () => `${sel} ${frame} ${replay?.id ?? ""}`, market = () => S.markets.find((m) => m.id === sel), size = () => (replay ? (slow ? DAY : BOTS[replay.method] ?? BOTS["1h"]) : SIZES[frame]);
  function paint() {
    if (!S) return;
    const m = market(), view = slow ? (replay || frame === "lent" ? "slow" : "means") : replay || data?.bot ? "bot" : "means";
    q("titre").textContent = replay ? `${replay.dir > 0 ? "Achat" : "Vente"} ${replay.name}, ${replay.methodName}` : `${m.name} : ${m.price === null ? "…" : num(m.price, m.digits)}`;
    q("play").hidden = !replay; q("zm").hidden = !!replay;
    if (!data || data.key !== key()) { q("back").hidden = !replay; return chart.wait(); }
    chart.set({ candles: data.candles, empty: replay ? "Trade trop ancien : ses prix ne sont plus en mémoire" : undefined, market: m, size: size(), show: views[view], trades: [...S.open, ...S.closed].filter((t) => t.market === sel), zone: data.zone, bot: slow ? undefined : data.bot, line: data.line, replay, shown, label: `Graphique, ${m.name}` });
    legend(m, view);
  }
  function legend(m, view) {
    const { holes, marks, live, bursts, zones } = chart.seen(), k = (color, t, thin) => `<span><i class="${thin ? "" : "q"}" style="background:${color}"></i>${t}</span>`, bot = view === "bot" && data.bot;
    q("back").hidden = live && !replay;
    const missing = slow || replay || data.bot ? "" : absent(frame, sel, S.rules);
    q("note").textContent = replay ? (replay.closedAt ? `Sortie : ${replay.why}, ${eur(replay.pnl)}, soit ${stake(replay.r)}.` : "Trade encore ouvert.") : (live ? (data.live ? `En direct, prix de ${hm(m.at)}. ` : m.at ? `Marché fermé, dernier prix le ${when(m.at)}. ` : "") : "Tu regardes le passé. ") + missing + "Glisse le graphique pour remonter le temps, − et + pour changer le zoom.";
    html(q("lg"), k(C.up, "le prix a monté") + k(C.down, "il a baissé") + (view === "slow" ? k(C.warn, "ligne d'achat : plus haut des 48 journées d'avant", true) : view === "means" ? k(C.blue, "moyenne des 50 dernières bougies", true) + k(C.amber, "des 200 dernières", true) : "")
      + (bot ? (bursts ? k("#fff", "bougie d'élan, avec un halo si toutes les conditions sont là") : "") + k(C.gold, "niveau à dépasser : 20 bougies d'avant", true) + k(C.amber, bot.both ? "tendance : 50 dernières journées" : "tendance : 200 dernières bougies", true) : "")
      + (zones ? k("rgba(255,93,108,.5)", "perte possible, jusqu'au stop") + k("rgba(61,220,132,.45)", "gain au mieux") : "") + (data.zone && view === "means" && live ? k("rgba(124,92,255,.5)", "zone la plus échangée") : "") + (marks ? "<span>▲▼ entrée du bot, ■ sortie</span>" : "") + (holes ? "<span>┊ marché fermé ou prix manquants</span>" : ""));
  }
  async function candles() {
    const n = ++seq, k = key();
    const d = await get(`/candles?market=${sel}&frame=${frame}${replay ? `&trade=${encodeURIComponent(replay.id)}` : ""}`);
    if (n === seq) { data = { ...d, key: k }; paint(); }
  }
  async function news() {
    const m = sel, el = q("news");
    if (newsOf !== m) { newsOf = m; html(el, none("Je cherche les actualités…")); }
    const l = await get(`/news?market=${m}`);
    if (m === sel) html(el, l.length ? newsList(l) : none("Pas d'actualité trouvée."));
  }
  const quiet = (p) => p.catch(() => {}); // le cadre réessaie, et le message est déjà affiché
  function stop() { clearInterval(timer); timer = null; shown = null; q("play").textContent = "Rejouer"; }
  function choose(id, trade = null) { stop(); replay = trade; sel = id; chart.reset(); draw(); quiet(candles()); quiet(news()); }
  function draw() {
    if (!S) return;
    q("nt").textContent = `Actualités : ${market().name}`;
    html(q("mk"), S.markets.map((m) => `<button data-m="${m.id}" data-k="m${m.id}" aria-pressed="${m.id === sel && !replay}"><span class="nom">${coin(m.id)}${esc(m.name)}</span><span><b>${m.price === null ? "…" : num(m.price, m.digits)}</b>${!m.open && m.price !== null ? ` <i class="mut">fermé</i>` : m.change === null ? "" : ` <i class="${cls(m.change)}" title="Variation sur 24 heures">${m.change > 0 ? "▲" : "▼"} ${num(Math.abs(m.change))} %</i>`}</span><span class="mut">${where(m, slow)}</span></button>`).join(""));
    html(q("tf"), replay ? "" : frames.map(([k, l]) => `<button data-f="${k}" data-k="f${k}" aria-pressed="${k === frame}">${l}</button>`).join(""));
    html(q("open"), S.open.length ? [...S.open].sort((a, b) => b.openedAt - a.openedAt).map((t) => `<div class="item"><div class="row"><b>${t.dir > 0 ? "▲ Achat" : "▼ Vente"} ${esc(t.name)}</b><b class="${cls(t.pnl)}">${eur(t.pnl)}</b></div><p>${slow ? "" : `${esc(t.methodName)}. `}${esc(t.reason)}</p><p>Entrée ${num(t.entry, t.digits)}, stop ${num(t.stop, t.digits)}, ${exitOf(t)}</p><p>Risque ${eur(t.riskEur, false)}${t.invested ? `, ${eur(t.invested, false)} investis` : `, ${stake(t.nowR)}`}, ouvert le ${when(t.openedAt)} <button class="petit" data-t="${esc(t.id)}" data-k="t${esc(t.id)}">Voir</button></p></div>`).join("")
      : none(slow ? "Aucun trade ouvert. C'est normal : ce compte peut attendre des semaines." : "Aucun trade ouvert. Les bots attendent une bougie d'élan qui remplit toutes leurs conditions."));
    paint();
  }
  root.addEventListener("click", (e) => {
    const m = e.target.closest("[data-m]"), f = e.target.closest("[data-f]"), t = e.target.closest("[data-t]"), z = e.target.closest("[data-z]");
    if (m) choose(m.dataset.m);
    if (f) { frame = f.dataset.f; chart.reset(); draw(); quiet(candles()); }
    if (z && data) chart.zoom(Number(z.dataset.z));
    if (t) { const x = [...S.open, ...S.closed].find((o) => o.id === t.dataset.t); if (x) { choose(x.market, x); q("titre").scrollIntoView({ behavior: "smooth", block: "center" }); } }
  });
  q("play").onclick = () => { if (timer) { stop(); return paint(); } if (!data?.candles.length) return; shown = Math.min(40, data.candles.length); q("play").textContent = "Arrêter"; timer = setInterval(() => { shown++; if (shown >= data.candles.length) stop(); paint(); }, 110); };
  q("back").onclick = () => { const was = replay; stop(); replay = null; chart.now(); draw(); if (was) quiet(candles()); };
  return { q, resize: () => chart.draw(), jobs: [[10_000, () => (replay ? undefined : candles())], [300_000, news]], arg(id) { if (S ? S.markets.some((m) => m.id === id) : false) choose(id); }, update(s) { S = s; draw(); } };
}

export const closedTable = (S, slow) => `<table><tr><th>Fermé</th><th>Marché</th>${slow ? "" : "<th>Bot</th>"}<th>Sortie</th><th class="n">Résultat</th>${slow ? "" : `<th class="n">Fois la mise</th>`}<th></th></tr>` + (S.closed.map((t) => `<tr><td class="st">${when(t.closedAt)}</td><td class="st">${t.dir > 0 ? "▲" : "▼"} ${esc(t.name)}</td>${slow ? "" : `<td class="st">${esc(t.methodName)}</td>`}<td>${esc(t.why)}</td><td class="n ${cls(t.r)}">${eur(t.pnl)}</td>${slow ? "" : `<td class="n ${cls(t.r)}">${signed(t.r, 1)}</td>`}<td><button class="petit" data-t="${esc(t.id)}" data-k="c${esc(t.id)}">Revoir</button></td></tr>`).join("") || `<tr><td colspan="7" class="mut">Aucun trade terminé.</td></tr>`) + "</table>";
export const refusals = (S) => S.refusals.map((r) => `<div class="item"><b>${r.dir > 0 ? "▲" : "▼"} ${esc(S.markets.find((m) => m.id === r.market)?.name ?? r.market)}</b><p>${when(r.at)} : ${esc(r.why)}</p></div>`).join("") || none("Aucun refus.");
/** Pause, Reprendre et Tout fermer : le nom du compte est toujours dans la question. */
export function buttons(d, path, name, now, load) {
  d.q("pause").onclick = () => { const S = now(); if (S?.stopped && !confirm(`${name} : il a perdu 10 % depuis son plus haut. Reprendre quand même ? La limite repartira du solde actuel.`)) return; post(`${path}${S?.paused ? "resume" : "pause"}`, load); };
  d.q("close").onclick = () => { if (confirm(`${name} : fermer tous ses trades fictifs et le mettre en pause ? L'autre compte ne change pas.`)) post(`${path}closeall`, load); };
}
export const head = (title, about, more = "") => `<div class="tete"><h1>${title}</h1><span data-b="etat"></span><p class="mut">${about}</p><span class="boutons">${more}<button data-b="pause">Pause</button><button data-b="close" class="danger">Tout fermer</button></span></div>`;

/** Recherche sur 25 ans de prix (2001 à 2026), réglage choisi avant de regarder. Voir docs/superpowers/specs/2026-12-26-recherche-methode-lente.md. */
const YEARS = [-0.1, 6.2, -0.3, 0.7, -5.0, 4.1, 1.3, 3.0, 5.6, 1.7, 2.0, 5.5, 3.1, 2.6, -3.1, 9.7, 10.2, -3.0, 6.0, 13.6, 7.8, 0.6, 9.2, 6.5, 9.3, -3.9];
const AGES = [["3 mois", 41, 0.4, -2.7, 5.9], ["6 mois", 35, 1.3, -3.9, 9.0], ["1 an", 27, 3.2, -4.6, 15.0], ["2 ans", 16, 6.1, -4.0, 25.3], ["3 ans", 14, 9.7, -4.8, 33.0], ["4 ans", 15, 13.6, -5.4, 37.9]];
export const slow = {
  id: "lent", name: "Compte lent", icon: `<path d="M6 3h12M6 21h12M7.5 3c0 5 9 6 9 9s-9 4-9 9M16.5 3c0 5-9 6-9 9s9 4 9 9"/>`,
  start(root) {
    root.innerHTML = head("Compte lent", "Une seule méthode, sur des journées entières. Il n'achète que les marchés qui battent leur record de 48 jours.") + `<div class="p full panne" data-b="panne" hidden></div><div class="kpis" data-b="kpis"></div>${deskHtml(true)}`
      + box("next", "Prochains achats possibles", "w6", "", none("Il achète un marché quand sa journée finit au-dessus de sa ligne d'achat, le plus haut des 48 journées d'avant."))
      + `<section class="p w6"><h2>Comment il travaille</h2><div class="item"><b>1. Il attend.</b><p>Une fois par jour et par marché, il compare le prix de fin de journée au plus haut des 48 journées d'avant.</p></div><div class="item"><b>2. Il achète, sans levier.</b><p>1 % du compte en jeu par trade, 3 % au total, et la moitié du compte investie au plus. Il ne parie jamais sur une baisse.</p></div><div class="item"><b>3. Il laisse faire.</b><p>Un stop limite la perte, un objectif prend le gain, et tout est vendu au bout de 72 jours. Un trade dure 6 jours en général.</p></div><div class="item"><b>4. Il est patient.</b><p>Environ 26 trades par an pour les 10 marchés. Des semaines sans rien faire sont normales.</p></div></section>`
      + `<section class="p full"><h2>À quoi s'attendre</h2><p>Sur 25 ans de vrais prix, cette méthode aurait gagné <b>environ 3,5 % par an</b> (de 2,9 à 4,5 selon le réglage), frais compris et avant impôts, avec une pire baisse de 11 %. <span class="mut">Sans les cryptos, plutôt 1,6 % par an. 6 années sur 26 ont perdu. C'est une méthode calme, pas un moyen de devenir riche, et le passé ne garantit rien.</span></p><div class="deux"><div><p class="mut">Résultat de chaque année dans l'essai, en %</p><div data-b="ans"></div></div><div><p class="mut">Où en serait le compte après un certain temps, selon la date de départ</p><div class="scroll libre"><table><tr><th>Après</th><th class="n">Encore en perte</th><th class="n">Au milieu</th><th class="n">9 fois sur 10, entre</th></tr>${AGES.map(([n, bad, mid, lo, hi]) => `<tr><td>${n}</td><td class="n">${bad} %</td><td class="n ${cls(mid)}">${signed(mid, 1, " %")}</td><td class="n">${signed(lo, 1)} et ${signed(hi, 1, " %")}</td></tr>`).join("")}</table></div></div></div></section>`
      + box("goals", "Prêt pour l'argent réel ?", "full") + box("closed", "Trades terminés", "w8") + box("ref", "Achats refusés", "w4") + box("log", "Journal", "full");
    for (const n of ["next", "closed", "ref", "log"]) root.querySelector(`[data-b="${n}"]`).classList.add("scroll");
    root.querySelector('[data-b="next"]').classList.add("libre");
    const d = desk(root, true), { q } = d;
    let S = null;
    const years = () => html(q("ans"), bars({ w: Math.max(280, q("ans").clientWidth), h: 210, label: "Résultat de chaque année, de 2001 à 2026", items: YEARS.map((v, i) => ({ name: String(2001 + i), v, tip: `${2001 + i} : ${signed(v, 1, " %")}` })) }));
    async function load() { S = await get("/lent/state"); draw(); }
    function draw() {
      // Fichier illisible : ce compte s'arrête, l'autre continue.
      q("panne").hidden = !S.problem; q("pause").disabled = q("close").disabled = !!S.problem;
      if (S.problem) return html(q("panne"), `<b class="neg">Le compte lent est arrêté.</b> ${esc(S.problem)} Le compte rapide continue normalement.`);
      const stop = stopText(S), n = Math.floor((S.now - S.since) / DAY), gain = S.balance - S.start;
      q("pause").textContent = S.paused ? "Reprendre" : "Pause"; html(q("etat"), stop ? `<span class="badge w">${stop}</span>` : "");
      html(q("kpis"), kpi("Compte fictif", eur(S.equity, false), `${eur(S.equity - S.start)} depuis le début, arrêt complet vers ${eur(S.peak * (1 - S.limits.stopPct / 100), false)}`) + kpi("Aujourd'hui", eur(S.today), `arrêt à −${S.limits.dayLossPct} % ; semaine ${eur(S.week)}, arrêt à −${S.limits.weekLossPct} %`, cls(S.today)) + kpi("Investi", eur(S.invested, false), `maximum ${S.limits.marginPct} % du compte, sans levier`) + kpi("Risqué en ce moment", eur(S.openRisk, false), `maximum ${S.limits.openRiskPct} % du compte`) + kpi("Trades gagnants", S.closedCount ? `${S.won} sur ${S.closedCount}` : "aucun trade", `environ 26 trades par an attendus`));
      d.update(S);
      const l = [...S.markets].sort((a, b) => Number(b.held) - Number(a.held) || (a.gap ?? 1e9) - (b.gap ?? 1e9));
      html(q("next"), `<table><tr><th>Marché</th><th class="n">Prix</th><th class="n">Ligne d'achat</th><th>Ce qu'il manque</th></tr>${l.map((m) => `<tr><td class="st">${coin(m.id)} ${esc(m.name)}</td><td class="n">${m.price === null ? "…" : num(m.price, m.digits)}</td><td class="n">${m.line === null ? "…" : num(m.line, m.digits)}</td><td>${m.held ? '<b class="pos">déjà acheté</b>' : m.gap === null ? '<span class="mut">chargement</span>' : m.gap <= 0 ? '<b class="pos">au-dessus : achat si la journée finit là</b>' : `<span class="st"><span class="jauge"><i style="width:${Math.max(2, 100 - Math.min(100, m.gap * 4))}%"></i></span> +${num(m.gap, 1)} %</span>`}</td></tr>`).join("")}</table>`);
      html(q("goals"), goals([[n >= 365, "1 an de démo", `${n} jour${n > 1 ? "s" : ""} sur 365`], [S.closedCount >= 25, "25 trades en démo", `${S.closedCount} sur 25`], [S.closedCount > 0 && gain > 0, "Démo gagnante", eur(gain)], [S.closedCount > 0 && !S.stops, "Aucun arrêt complet pendant la démo", S.stops ? `${S.stops} arrêt${S.stops > 1 ? "s" : ""}` : "aucun"]], "Même avec une bonne méthode, 1 départ sur 4 est encore en perte après un an. Ce compte ne passera jamais en réel tout seul."));
      html(q("closed"), closedTable(S, true)); html(q("ref"), refusals(S));
      html(q("log"), `<table>${S.events.map((e) => `<tr><td class="mut st">${when(e.at)}</td><td class="${e.bad ? "neg" : ""}">${esc(e.text)}</td></tr>`).join("") || `<tr><td class="mut">Rien pour l'instant.</td></tr>`}</table>`);
    }
    buttons(d, "lent/", "Compte lent", () => S, load); years();
    return { jobs: [[3000, load], ...d.jobs], arg: d.arg, resize() { d.resize(); years(); } };
  },
};
