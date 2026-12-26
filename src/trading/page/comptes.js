/** Écrans « Compte rapide » et « Compte lent » : deux comptes fictifs, chacun avec son argent, ses trades et ses boutons. */
import { C, cls, coin, day, esc, eur, get, hm, html, MONO, newsList, num, pct, post, sheet, signed, two, when } from "./base.js";
import { bars } from "./courbes.js";
import { candleChart, FRAMES, KIND, SIZES } from "./graphe.js";

const DAY = 86_400_000, ROLES = ["scanner", "analyste", "cerveau", "risque", "exécution"], ABOUT = { scanner: "Lit les prix", analyste: "Reconnaît le type de marché", cerveau: "Choisit la méthode et apprend", risque: "Accepte ou refuse", "exécution": "Ouvre et ferme les trades" }, ICON = { "validée": "✔", "à l'essai": "◐", "en pause": "⏸" };
const none = (text) => `<p class="mut">${text}</p>`, box = (name, title, size, more = "", body = "") => `<section class="p ${size}"><div class="bar"><h2>${title}</h2><span class="sp"></span>${more}</div>${body}<div data-b="${name}"></div></section>`;
const kpi = (l, v, s, c = "") => `<div class="p kpi"><small>${l}</small><b class="${c}">${v}</b><small>${s}</small></div>`;
const tile = (l, v, c = "") => `<div><small>${l}</small><b class="${c}">${v}</b></div>`;
const stopText = (S) => (S.learning ? `J'apprends : ${esc(S.learning)}` : S.stopped ? `Arrêt complet : −${S.limits.stopPct} % depuis le plus haut` : S.weekHalted ? `Arrêt jusqu'à lundi : −${S.limits.weekLossPct} %` : S.halted ? `Arrêt pour aujourd'hui : −${S.limits.dayLossPct} %` : S.paused ? "En pause" : "");
/** Conditions à remplir avant de parler d'argent réel : [faite, nom, où on en est]. */
const goals = (L, end) => { const n = L.filter((x) => x[0]).length; return `<p><b class="${n === L.length ? "pos" : ""}">${n === L.length ? `Les ${n} conditions sont remplies.` : `Pas encore : ${n} condition${n > 1 ? "s" : ""} sur ${L.length}.`}</b> <span class="mut">${end}</span></p>` + L.map(([ok, t, v]) => `<div class="item"><div class="row"><span>${ok ? '<b class="pos">✔</b>' : '<b class="mut">○</b>'} ${t}</span><span class="mut">${v}</span></div></div>`).join(""); };

/** Partie commune : marchés, graphique, trades ouverts et actualités. `slow` = compte lent, sur des journées. */
const deskHtml = (slow) => `<section class="p w8"><div class="marches" data-b="mk"></div><div class="bar"><h2 data-b="titre">Graphique</h2><span class="sp"></span><span class="choix" data-b="tf"></span><span class="choix" data-b="zm"><button data-z="1.55" aria-label="Voir plus de temps" title="Voir plus de temps">−</button><button data-z="0.65" aria-label="Voir de plus près" title="Voir de plus près">+</button></span><button data-b="play" hidden>Rejouer</button><button data-b="back" hidden>Retour au direct</button></div><div class="grand" data-b="graphe"></div><p class="mut note" data-b="note"></p><div class="mut lg" data-b="lg"></div></section>
<section class="p w4 pile"><h2>Trades ouverts</h2><div data-b="open" class="scroll"></div><h2 data-b="nt">Actualités</h2><div data-b="news" class="scroll"></div></section>`;
function desk(root, slow) {
  const q = (n) => root.querySelector(`[data-b="${n}"]`), frames = slow ? [["lent", "1 jour"], ["1h", "1 h"]] : FRAMES, chart = candleChart(q("graphe"), { moved: () => paint() });
  const show = new Set(["zone", "m50", "m200", "type", "trades"]), only = new Set(["trades"]);
  let S = null, sel = "or", frame = slow ? "lent" : "1h", data = null, seq = 0, replay = null, shown = null, timer = null, newsOf = null;
  const key = () => `${sel} ${frame} ${replay?.id ?? ""}`, market = () => S.markets.find((m) => m.id === sel), size = () => (replay ? (slow ? DAY : SIZES["1h"]) : SIZES[frame]);
  function paint() {
    if (!S) return;
    const m = market(), daily = slow && (replay || frame === "lent");
    q("titre").textContent = replay ? `${replay.dir > 0 ? "Achat" : "Vente"} ${replay.name}, ${replay.methodName}` : `${m.name} : ${m.price === null ? "…" : num(m.price, m.digits)}`;
    q("play").hidden = !replay; q("zm").hidden = !!replay;
    if (!data || data.key !== key()) { q("back").hidden = !replay; return chart.wait(); }
    chart.set({ candles: data.candles, market: m, size: size(), show: daily ? only : show, trades: [...S.open, ...S.closed].filter((t) => t.market === sel && t.riskEur > 0), zone: data.zone, regimes: data.regimes, line: data.line, replay, shown, label: `Graphique, ${m.name}` });
    legend(m, daily);
  }
  function legend(m, daily) {
    const { holes, marks, live } = chart.seen(), k = (color, t, thin) => `<span><i class="${thin ? "" : "q"}" style="background:${color}"></i>${t}</span>`, zone = data.zone && !daily && (live || replay);
    q("back").hidden = live && !replay;
    q("note").textContent = replay ? (replay.closedAt ? `Sortie : ${replay.why}. ${!slow && replay.r < 0 ? `Leçon : ${replay.reviewed ? replay.mistake ?? "-" : "à étudier demain"}. ` : ""}` : "Trade encore ouvert.") : (live ? (data.live ? `En direct, prix de ${hm(m.at)}. ` : m.at ? `Marché fermé, dernier prix le ${when(m.at)}. ` : "") : "Tu regardes le passé. ") + "Glisse le graphique pour remonter le temps, − et + pour changer le zoom.";
    html(q("lg"), k(C.up, "le prix a monté") + k(C.down, "il a baissé") + (daily ? k(C.warn, "ligne d'achat : plus haut des 48 journées d'avant", true) : replay ? "" : k(C.blue, "moyenne des 50 dernières bougies", true) + k(C.amber, "des 200 dernières", true)) + (zone ? k("rgba(124,92,255,.5)", "zone la plus échangée") : "") + (marks ? "<span>▲▼ entrée du bot, ■ sortie</span>" : "") + (holes ? "<span>┊ marché fermé ou prix manquants</span>" : "") + (data.regimes && !replay && !daily ? `<span>Bande du bas, marché vu par le bot :</span>${Object.entries(KIND).map(([n, [c]]) => k(c, n)).join("")}` : ""));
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
    html(q("mk"), S.markets.map((m) => `<button data-m="${m.id}" data-k="m${m.id}" aria-pressed="${m.id === sel && !replay}"><span class="nom">${coin(m.id)}${esc(m.name)}</span><span><b>${m.price === null ? "…" : num(m.price, m.digits)}</b>${m.change === null ? "" : ` <i class="${cls(m.change)}" title="Variation sur 24 heures">${m.change > 0 ? "▲" : "▼"} ${num(Math.abs(m.change))} %</i>`}</span><span class="mut">${m.problem ? "prix indisponible" : slow ? (m.held ? "acheté" : m.gap === null ? "chargement" : m.gap <= 0 ? "au-dessus de sa ligne" : `achat à +${num(m.gap, 1)} %`) : m.regime ? `${m.open ? "" : "fermé, "}${m.regime}` : "chargement"}</span></button>`).join(""));
    html(q("tf"), replay ? "" : frames.map(([k, l]) => `<button data-f="${k}" data-k="f${k}" aria-pressed="${k === frame}">${l}</button>`).join(""));
    html(q("open"), S.open.length ? [...S.open].sort((a, b) => b.riskEur - a.riskEur).map((t) => `<div class="item"><div class="row"><b>${t.dir > 0 ? "▲ Achat" : "▼ Vente"} ${esc(t.name)}</b><b class="${cls(t.riskEur ? t.pnl : t.nowR)}">${t.riskEur ? eur(t.pnl) : `à blanc, ${pct(t.nowR)}`}</b></div><p>${esc(t.reason)}</p><p>Entrée ${num(t.entry, t.digits)}, stop ${num(t.stop, t.digits)}, objectif ${t.legs.map((l) => num(l.target, t.digits)).join(" / ")}</p><p>${t.riskEur ? `Risque ${eur(t.riskEur, false)}${t.invested ? `, ${eur(t.invested, false)} investis` : ""}, ouvert` : "Entraînement sans argent, ouvert"} le ${when(t.openedAt)} <button class="petit" data-t="${esc(t.id)}" data-k="t${esc(t.id)}">Voir</button></p></div>`).join("")
      : none(slow ? "Aucun trade ouvert. C'est normal : ce compte peut attendre des semaines." : "Aucun trade ouvert. Le bot regarde chaque bougie d'une heure et n'entre que si une méthode donne un signal."));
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

const closedTable = (S, slow) => `<table><tr><th>Fermé</th><th>Marché</th>${slow ? "" : "<th>Méthode</th>"}<th>Sortie</th>${slow ? "" : "<th>Leçon</th>"}<th class="n">Résultat</th><th></th></tr>` + (S.closed.map((t) => `<tr><td>${when(t.closedAt)}</td><td>${t.dir > 0 ? "▲" : "▼"} ${esc(t.name)}</td>${slow ? "" : `<td>${esc(t.methodName)}</td>`}<td>${esc(t.why)}</td>${slow ? "" : `<td>${t.r >= 0 ? "" : t.reviewed ? esc(t.mistake ?? "-") : "à étudier"}</td>`}<td class="n ${cls(t.r)}">${t.riskEur ? eur(t.pnl) : `à blanc, ${pct(t.r)}`}</td><td><button class="petit" data-t="${esc(t.id)}" data-k="c${esc(t.id)}">Revoir</button></td></tr>`).join("") || `<tr><td colspan="7" class="mut">Aucun trade terminé.</td></tr>`) + "</table>";
const refusals = (S) => S.refusals.map((r) => `<div class="item"><b>${r.dir > 0 ? "▲" : "▼"} ${esc(S.markets.find((m) => m.id === r.market)?.name ?? r.market)}</b><p>${when(r.at)} : ${esc(r.why)}</p></div>`).join("") || none("Aucun refus.");
/** Pause, Reprendre et Tout fermer : le nom du compte est toujours dans la question. */
function buttons(d, path, name, now, load) {
  d.q("pause").onclick = () => { const S = now(); if (S?.stopped && !confirm(`${name} : il a perdu 10 % depuis son plus haut. Reprendre quand même ? La limite repartira du solde actuel.`)) return; post(`${path}${S?.paused ? "resume" : "pause"}`, load); };
  d.q("close").onclick = () => { if (confirm(`${name} : fermer tous ses trades fictifs et le mettre en pause ? L'autre compte ne change pas.`)) post(`${path}closeall`, load); };
}
const head = (title, about, more = "") => `<div class="tete"><h1>${title}</h1><span data-b="etat"></span><p class="mut">${about}</p><span class="sp"></span>${more}<button data-b="pause">Pause</button><button data-b="close" class="danger">Tout fermer</button></div>`;

export const fast = {
  id: "rapide", name: "Compte rapide", icon: `<path d="M13 2.5 5 13.5h6l-1 8 8-11h-6z"/>`,
  start(root) {
    root.innerHTML = head("Compte rapide", "5 méthodes, sur les bougies d'une heure.", `<button data-b="learn">Réapprendre</button>`) + `<div class="kpis" data-b="kpis"></div><div class="roles" data-b="roles" aria-label="Les 5 rôles du bot"></div>${deskHtml(false)}`
      + box("models", "Ce que valent les méthodes", "full", "", none("Résultat moyen par trade, en % de la somme risquée, sur des prix que le bot n'a pas utilisés pour se régler. Un bon passé ne garantit rien."))
      + box("btr", "Backtest du bot entier", "full", `<button data-b="bt">Lancer le backtest</button>`, none("Le bot rejoue le passé avec un seul compte et ses vraies règles de risque. Chaque semaine, il réapprend avec les prix déjà connus, puis trade la semaine suivante, qu'il n'a jamais vue. Le test est refait avec 6 dates de départ réparties sur toute la période : un bon bot doit gagner à chaque fois."))
      + box("goals", "Prêt pour l'argent réel ?", "full")
      + `<section class="p w4"><div class="bar"><h2 data-b="cm"></h2><span class="sp"></span><button data-b="pm" aria-label="Mois précédent">‹</button><button data-b="nm" aria-label="Mois suivant">›</button></div><div class="cal" data-b="cal"></div></section>`
      + box("mist", "Mes erreurs", "w4") + box("less", "Ce que j'ai changé", "w4") + box("closed", "Trades terminés", "w8") + box("ref", "Trades refusés", "w4") + box("log", "Journal", "full");
    for (const n of ["models", "less", "closed", "ref", "log"]) root.querySelector(`[data-b="${n}"]`).classList.add("scroll");
    root.querySelector('[data-b="models"]').classList.add("libre");
    const d = desk(root, false), { q } = d, month = new Date();
    let S = null, R = null, read = false;
    month.setDate(1);
    async function load() {
      const was = S?.testing; S = await get("/state");
      draw();
      if (!read || (was && !S.testing)) { R = await get("/report"); read = true; report(); draw(); }
    }
    function draw() {
      const act = S.models.filter((m) => m.weight > 0).length, val = S.models.filter((m) => m.status === "validée").length, stop = stopText(S);
      q("pause").textContent = S.paused ? "Reprendre" : "Pause"; q("learn").disabled = S.learning !== null || !S.ready; q("bt").disabled = !S.ready || S.testing !== null; q("bt").textContent = S.testing !== null ? `En cours : ${S.testing}` : "Lancer le backtest";
      html(q("etat"), stop ? `<span class="badge w">${stop}</span>` : "");
      html(q("kpis"), kpi("Compte fictif", eur(S.equity, false), `${eur(S.equity - S.start)} depuis le début, arrêt complet vers ${eur(S.peak * (1 - S.limits.stopPct / 100), false)}`) + kpi("Aujourd'hui", eur(S.today), `arrêt à −${S.limits.dayLossPct} % ; semaine ${eur(S.week)}, arrêt à −${S.limits.weekLossPct} %`, cls(S.today)) + kpi("Risqué en ce moment", eur(S.openRisk, false), `maximum ${S.limits.openRiskPct} % du compte`) + kpi("Trades gagnants", S.closedCount ? `${S.won} sur ${S.closedCount}` : "aucun trade", `${S.dryCount} à blanc terminés`) + kpi("Réglages avec mise", `${act} sur ${S.models.length}`, `${val} validé${val > 1 ? "s" : ""}, ${act - val} à l'essai`));
      html(q("roles"), ROLES.map((r) => { const e = S.events.find((x) => x.role === r), on = e && S.now - e.at < 120_000; return `<div class="role ${on ? (e.bad ? "bad" : "on") : ""}"><b>${r}</b>${e ? `<time>${hm(e.at)}</time>` : ""}<p>${esc(e ? e.text : ABOUT[r])}</p></div>`; }).join(""));
      d.update(S); models(); cal(); ready();
      const mi = Object.entries(S.mistakes).sort((a, b) => b[1] - a[1]), mx = Math.max(1, ...mi.map((x) => x[1]));
      html(q("mist"), mi.length ? mi.map(([n, c]) => `<div class="hb"><span>${esc(n)}</span><i style="width:${(100 * c) / mx}%"></i><span>${c}</span></div>`).join("") + none("Trades en démo et à blanc.") : none("Rien à analyser pour l'instant. Chaque perte est étudiée un jour après sa fermeture."));
      html(q("less"), S.lessons.length ? S.lessons.map((l) => `<div class="item"><div class="row"><b>${esc(l.method)}, ${esc(l.group)}</b><span class="st">${ICON[l.status] ?? ""} ${esc(l.status)}</span></div><p>${when(l.at)} : ${esc(l.text)}</p></div>`).join("") : none("Le premier apprentissage est en cours."));
      html(q("closed"), closedTable(S, false)); html(q("ref"), refusals(S));
      html(q("log"), `<table>${S.events.map((e) => `<tr><td class="mut st">${when(e.at)}</td><td class="cap">${e.role}</td><td class="${e.bad ? "neg" : ""}">${esc(e.text)}</td></tr>`).join("")}</table>`);
    }
    function models() {
      const G = [...new Set(S.markets.map((m) => m.group))];
      html(q("models"), `<table><tr><th>Méthode</th>${G.map((g) => `<th class="cap">${g}</th>`).join("")}</tr>` + S.methods.map((m) => `<tr><td class="large"><b>${esc(m.name)}</b><br><span class="mut">${esc(m.about)}</span></td>${G.map((g) => { const x = S.models.find((o) => o.method === m.id && o.group === g); if (!x) return `<td class="mut">pas encore testée</td>`; const p = x.params; return `<td class="moyen"><span class="st"><b>${ICON[x.status]} ${esc(x.status)}</b></span><br><span class="${cls(x.test.avg)}">${pct(x.test.avg)}</span> <span class="mut">sur ${x.test.n} trades</span><br><small class="mut">${x.weight ? `mise ${num(x.weight * S.limits.riskPct)} % du compte` : "à blanc"}${p.skip.length ? `, évite : ${p.skip.join(", ")}` : ""}</small></td>`; }).join("")}</tr>`).join("") + "</table>");
    }
    function cal() {
      const y = month.getFullYear(), m = month.getMonth(), off = (new Date(y, m, 1).getDay() + 6) % 7, n = new Date(y, m + 1, 0).getDate();
      q("cm").textContent = month.toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
      let h = ["L", "M", "M", "J", "V", "S", "D"].map((x) => `<div class="h">${x}</div>`).join("") + `<div class="vide"></div>`.repeat(off);
      for (let i = 1; i <= n; i++) { const x = S.days[`${y}-${two(m + 1)}-${two(i)}`]; h += `<div class="${x ? (x.pnl >= 0 ? "g" : "r") : ""}" ${x ? `data-tip="${x.n} trade(s) : ${eur(x.pnl)}"` : ""}>${i}${x ? `<b>${x.pnl > 0 ? "+" : ""}${num(x.pnl, 0)} €</b>` : ""}</div>`; }
      html(q("cal"), h);
    }
    /** Ce qu'il reste à prouver avant de parler d'argent réel. */
    function ready() {
      const n = Math.floor((S.now - S.since) / DAY), gain = S.balance - S.start, left = n >= 14 && S.closedCount > 2 && S.closedCount < 100 ? Math.ceil(((100 / S.closedCount - 1) * n) / 30.4) : 0;
      html(q("goals"), goals([[R?.verdict === "solide", "Backtest solide", R ? { perdant: "perdant", "pas prouvé": "rien de prouvé pour l'instant", solide: "oui" }[R.verdict] : "pas encore lancé"], [n >= 90, "3 mois de démo", `${n} jour${n > 1 ? "s" : ""} sur 90`], [S.closedCount >= 100, "100 trades en démo", `${S.closedCount} sur 100${left ? `, encore ${left > 24 ? "plus de 2 ans" : `${left} mois environ`} à ce rythme` : ""}`], [S.closedCount > 0 && gain > 0, "Démo gagnante", eur(gain)], [S.closedCount > 0 && !S.stops, "Aucun arrêt complet pendant la démo", S.stops ? `${S.stops} arrêt${S.stops > 1 ? "s" : ""}` : "aucun"]], "Le bot ne passera jamais en réel tout seul. Il faudra un compte chez un courtier, et ta demande."));
    }
    function report() {
      if (!R) return html(q("btr"), none("Pas encore lancé. Compte une à deux minutes. Le résultat reste ensuite affiché ici."));
      const n = (x) => (x === null ? "-" : num(x)), gain = R.end - R.start, mx = Math.max(1, ...R.spread.map((s) => s.n)), why = Object.entries(R.refusals).sort((a, b) => b[1] - a[1]), date = (x) => day(x), lab = (s) => (s.from <= -99 ? `moins de ${num(s.to * 100, 0)} %` : s.to >= 99 ? `plus de ${num(s.from * 100, 0)} %` : `${num(s.from * 100, 0)} à ${num(s.to * 100, 0)} %`);
      html(q("btr"), `<div class="tiles">${tile("Compte à la fin", eur(R.end, false)) + tile("Résultat", signed((100 * gain) / R.start, 1, " %"), cls(gain)) + tile("Pire baisse", `−${num(R.maxDrawdownPct, 1)} %`) + tile("Pire journée", `${num(R.worstDay, 1)} %`) + tile("Trades gagnants", R.trades ? `${R.won} sur ${R.trades}` : "aucun") + tile("Gain moyen", eur(R.avgWin)) + tile("Perte moyenne", eur(R.avgLoss)) + tile("Profit factor", n(R.profitFactor)) + tile("Preuve (il faut 2)", R.t ? num(R.t, 1) : "-") + tile("Sharpe", n(R.sharpe)) + tile("Sortino", n(R.sortino)) + tile("Achats / ventes", `${R.longs} / ${R.shorts}`) + tile("Trades refusés", why.reduce((a, x) => a + x[1], 0))}</div>
        <p><b class="${R.verdict === "solide" ? "pos" : R.verdict === "perdant" ? "neg" : ""}">${{ perdant: "Perdant : ne passe pas en argent réel avec ces méthodes.", "pas prouvé": "Rien n'est prouvé : ne passe pas en argent réel. Regarde les dates de départ plus bas : le résultat dépend trop de la période.", solide: "Solide sur le passé. À confirmer par 3 mois et 100 trades en démo avant de penser au réel." }[R.verdict]}</b> <span class="mut">${R.bestMonthsPct === null ? "" : `Les 2 meilleurs mois font ${num(R.bestMonthsPct, 0)} % du gain. `}Un profit factor sous 1 veut dire que les pertes dépassent les gains.${R.stoppedAt ? ` Arrêt complet le ${date(R.stoppedAt)} : le backtest s'arrête là, car le vrai bot attendrait ta décision.` : R.lastTradeAt && R.to - R.lastTradeAt > 60 * DAY ? ` Attention : aucun trade depuis le ${date(R.lastTradeAt)}.` : ""}</span></p><p class="mut">Calculé le ${when(R.at)}.${why.length ? ` Pourquoi des trades ont été refusés : ${why.map(([k, x]) => `${esc(k)} (${x})`).join(", ")}.` : ""}</p>
        <div class="deux"><div><p data-b="tip2" class="petit"></p><canvas data-b="eq" class="courbe" role="img" aria-label="Valeur du compte pendant le backtest"></canvas></div><div><p class="mut">Nombre de trades selon le résultat, en % de la somme risquée</p>${R.spread.map((s) => `<div class="hb"><span>${lab(s)}</span><i style="width:${(100 * s.n) / mx}%"></i><span>${s.n}</span></div>`).join("")}</div></div>
        <h3>Et si le bot avait démarré à une autre date ?</h3><div class="scroll"><table><tr><th>Départ</th><th class="n">Durée</th><th class="n">Résultat</th><th class="n">Trades</th><th>Arrêt complet à −10 %</th></tr>${R.starts.map((x, i) => `<tr><td>${date(x.from)}${i ? "" : " (détaillé ci-dessus)"}</td><td class="n">${num((R.to - x.from) / 2_629_800_000, 0)} mois</td><td class="n ${cls(x.pct)}">${signed(x.pct, 1, " %")}</td><td class="n">${x.trades}</td><td>${x.stoppedAt ? date(x.stoppedAt) : "non"}</td></tr>`).join("")}</table></div>
        <h3>Les 5 pires pertes</h3><div class="scroll"><table><tr><th>Date</th><th>Marché</th><th>Méthode</th><th>Sortie</th><th class="n">Perte</th></tr>${R.worst.map((x) => `<tr><td>${date(x.at)}</td><td>${esc(x.market)}</td><td>${esc(x.method)}</td><td>${esc(x.why)}</td><td class="n neg">${eur(x.pnl)}</td></tr>`).join("")}</table></div>`);
      curve();
    }
    function curve(hover) {
      const cv = q("eq"); if (!cv || !R) return;
      const { g, w, h } = sheet(cv), c = R.curve, v = R.starts.flatMap((s) => s.curve.map((x) => x[1])); let lo = Math.min(...v), hi = Math.max(...v);
      const p = (hi - lo) * 0.12 || 1; lo -= p; hi += p; g.font = `11px ${MONO}`; g.textBaseline = "middle";
      const X = (t) => 6 + ((t - R.from) / (R.to - R.from)) * (w - 82), Y = (x) => 8 + ((hi - x) / (hi - lo)) * (h - 34);
      for (let i = 0; i < 4; i++) { const x = lo + ((hi - lo) * (i + 0.5)) / 4, y = Y(x); g.strokeStyle = C.grid; g.beginPath(); g.moveTo(0, y); g.lineTo(w - 72, y); g.stroke(); g.fillStyle = C.mut; g.fillText(`${num(x, 0)} €`, w - 66, y); }
      for (let i = 1; i < 4; i++) { const t = R.from + ((R.to - R.from) * i) / 4; g.fillText(day(t, { month: "short", year: "2-digit" }), X(t) - 24, h - 10); }
      g.strokeStyle = "#5d5b74"; g.setLineDash([3, 4]); g.beginPath(); g.moveTo(0, Y(R.start)); g.lineTo(w - 72, Y(R.start)); g.stroke(); g.setLineDash([]);
      const line = (l, color, lw) => { g.strokeStyle = color; g.lineWidth = lw; g.beginPath(); l.forEach((x, i) => (i ? g.lineTo(X(x[0]), Y(x[1])) : g.moveTo(X(x[0]), Y(x[1])))); g.stroke(); };
      R.starts.slice(1).forEach((s) => line(s.curve, "#66647e", 1.2)); line(c, C.violet, 2);
      const k = hover ?? c.length - 1;
      q("tip2").innerHTML = `${day(c[k][0])} : ${eur(c[k][1], false)} <span class="mut">(violet : premier départ, gris : les autres)</span>`;
      if (hover !== undefined) { g.fillStyle = "#fff"; g.beginPath(); g.arc(X(c[k][0]), Y(c[k][1]), 4, 0, 7); g.fill(); }
      cv.onpointermove = (e) => { const t = R.from + ((e.offsetX - 6) / (w - 82)) * (R.to - R.from); let k = c.findIndex((x) => x[0] >= t); if (k < 0) k = c.length - 1; if (k && t - c[k - 1][0] < c[k][0] - t) k--; curve(k); }; cv.onpointerleave = () => curve();
    }
    buttons(d, "", "Compte rapide", () => S, load);
    q("learn").onclick = () => post("learn", load); q("bt").onclick = () => post("backtest", load);
    q("pm").onclick = () => { month.setMonth(month.getMonth() - 1); cal(); }; q("nm").onclick = () => { month.setMonth(month.getMonth() + 1); cal(); };
    return { jobs: [[3000, load], ...d.jobs], arg: d.arg, resize() { d.resize(); curve(); } };
  },
};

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
