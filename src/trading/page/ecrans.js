/** Écrans « Quant », « Saisons » et « Pays » : de vraies données publiques, expliquées simplement. */
import { C, cls, coin, day, esc, flag, get, html, newsList, num, panel, signed, store, when } from "./base.js";
import { bars, histogram, lines, spark, surface, tint } from "./courbes.js";

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR, WHITE = "#f3f1ff";
const part = (name, title, size, help, body = "") => `<section class="p ${size}"><div class="bar"><h2>${title}</h2><small class="mut" data-b="${name}-titre"></small></div>${body}<div data-b="${name}"></div>${help ? `<p class="mut aide">${help}</p>` : ""}</section>`;
const pills = (l, sel) => l.map((m) => `<button data-m="${m.id}" data-k="m${m.id}" aria-pressed="${m.id === sel}">${coin(m.id)} ${esc(m.name)}</button>`).join("");
const wide = (el) => Math.max(260, el.clientWidth);
const finder = (root) => (n) => root.querySelector(`[data-b="${n}"]`);

export const quant = {
  id: "quant", name: "Quant", icon: `<path d="M3 20h18M4 19c4 0 5-14 8-14s4 14 8 14M12 5v14"/>`,
  start(root) {
    root.innerHTML = `<div class="tete"><h1>Quant</h1><span class="choix" data-b="mk"></span><p class="mut">Les chiffres derrière les marchés. Pour comprendre, pas pour décider : le bot ne s'en sert jamais.</p></div>`
      + part("rep", "Répartition des journées", "w4", "Chaque barre compte les journées qui ont fini à ce niveau. La courbe blanche montre ce qu'on aurait avec un pur hasard : les vrais marchés ont plus de journées extrêmes.")
      + part("vol", "Volatilité attendue", "w4", "Prix de la peur sur les options : plus c'est haut, plus les traders attendent de gros mouvements. À gauche, les baisses. Fais tourner avec la souris.", `<span class="choix" data-b="coin"></span><div data-b="vol3" class="relief"></div>`)
      + part("taux", "Courbe des taux américains", "w4", "Ce que paient les États-Unis pour emprunter, de 3 mois à 30 ans, semaine par semaine sur un an.", `<div data-b="taux3" class="relief"></div>`)
      + part("cot", "Paris des gros acteurs", "w4", "Contrats des fonds à New York et Chicago, comparés à leurs 3 dernières années : 0 = jamais aussi vendeurs, 100 = jamais aussi acheteurs. Publié chaque semaine, avec quelques jours de retard.")
      + part("ind", "Peur, taux et dollar", "w4", "")
      + part("gains", "Carte des gains", "w4", "En %. Vert : le prix a monté, rouge : il a baissé.")
      + part("cor", "Qui bouge avec qui ?", "full", "De −1 à 1, sur les 90 dernières journées. Proche de 1 : les deux marchés bougent ensemble, donc deux trades dessus font presque le même pari. Proche de −1 : ils font l'inverse.");
    const q = finder(root), vol3 = surface(q("vol3")), taux3 = surface(q("taux3"));
    let S = null, sel = "nasdaq", coinId = "BTC";
    const rep = panel(q("rep"), () => `/t/repartition?market=${sel}`, (d, el) => {
      html(el, histogram({ w: wide(el), h: 240, d, label: `Répartition de ${d.n} journées, écart type ${num(d.sd)} %` }) + `<p class="chiffres">${num(d.n, 0)} journées depuis ${day(d.since, { month: "long", year: "numeric" })} · écart type <b>${num(d.sd)} %</b> · au-delà de 2 écarts types <b>${num(d.beyond2, 1)} %</b> <span class="mut">(hasard : 4,6 %)</span> · au-delà de 3 <b>${num(d.beyond3)} %</b> <span class="mut">(hasard : 0,27 %)</span> · la dernière journée fait mieux que <b>${num(d.rank, 0)} %</b> des autres</p>`);
    });
    const vol = panel(q("vol"), () => `/t/surface?coin=${coinId}`, (d, el) => {
      const mid = d.strikes.indexOf(100), days = (n) => (n < 60 ? `${n} j` : `${Math.round(n / 30.4)} mois`), i30 = d.days.reduce((a, x, i) => (Math.abs(x - 30) < Math.abs(d.days[a] - 30) ? i : a), 0), skew = d.rows[i30][d.strikes.indexOf(90)] - d.rows[i30][d.strikes.indexOf(110)];
      vol3.set({ rows: d.rows, xs: d.strikes.map((x) => `${x} %`), ys: d.days.map(days), xTitle: "prix visé (% du prix actuel)", yTitle: "durée", z: (x) => `${num(x, 0)} %`, label: "Volatilité attendue selon le prix visé et la durée", note: (i, j) => `Prix visé : ${num((d.price * d.strikes[j]) / 100, 0)} $ (${d.strikes[j]} %)\nDans ${days(d.days[i])}\nVolatilité : ${num(d.rows[i][j], 1)} % par an` });
      q("vol-titre").textContent = "options sur Deribit";
      html(el, `<p class="chiffres">Prix ${num(d.price, 0)} $ · au prix actuel : ${d.days.map((n, i) => [n, d.rows[i][mid]]).filter((_, i) => i % Math.ceil(d.days.length / 4) === 0).map(([n, v]) => `${days(n)} <b>${num(v, 1)} %</b>`).join(" · ")} · peur d'une baisse à ${days(d.days[i30])} <b class="${skew > 1 ? "neg" : ""}">${signed(skew, 1)} pt</b></p>`);
    }, vol3.clear);
    const taux = panel(q("taux"), "/t/courbe", (d, el) => {
      const last = d.rows.at(-1), first = d.rows[0];
      taux3.set({ rows: d.rows.filter((_, i) => i % 2 === 0), xs: d.names, ys: d.at.filter((_, i) => i % 2 === 0).map((t) => day(t, { month: "short", year: "2-digit" })), xTitle: "durée de l'emprunt", yTitle: "date", z: (x) => `${num(x, 2)} %`, label: "Taux américains sur un an", note: (i, j) => `${day(d.at[i * 2])}\nTaux à ${d.names[j]} : ${num(d.rows[i * 2][j])} %` });
      q("taux-titre").textContent = `au ${day(d.at.at(-1))}`;
      html(el, `<p class="chiffres">${d.names.map((n, j) => `${n} <b>${num(last[j])} %</b> <span class="mut">(${signed(last[j] - first[j])} en 1 an)</span>`).join(" · ")}</p>`);
    }, taux3.clear);
    const cot = panel(q("cot"), "/t/cot", (l, el) => {
      const ends = l.filter((x) => x.index <= 10 || x.index >= 90);
      q("cot-titre").textContent = l[0] ? `au ${day(Math.max(...l.map((x) => x.at)))}` : "";
      html(el, `<div class="cot">${l.map((x) => `<div data-tip="${esc(`${x.name}\n${x.net >= 0 ? "Acheteurs" : "Vendeurs"} : ${num(Math.abs(x.net), 0)} contrats d'avance${x.before === null ? "" : `\nSur une semaine : ${signed(x.net - x.before, 0)}`}\n${num(x.longPct, 0)} % de paris à la hausse`)}"><span>${esc(x.name)}</span><i><b class="${x.index >= 50 ? "h" : "b"}${x.index <= 10 || x.index >= 90 ? " fort" : ""}" style="width:${Math.max(1, x.index)}%"></b></i><em>${num(x.index, 0)}</em></div>`).join("")}</div><p class="chiffres">${ends.length ? `Extrêmes : ${ends.map((x) => `<b class="${x.index >= 90 ? "pos" : "neg"}">${esc(x.name)} ${x.index >= 90 ? "très acheté" : "très vendu"}</b>`).join(", ")}` : "Aucun extrême cette semaine."}</p>`);
    });
    const ind = panel(q("ind"), "/t/taux", (l, el) => {
      html(el, `<div class="scroll libre"><table><tr><th>Mesure</th><th class="n">Valeur</th><th class="n">Sur 1 mois</th><th>Sur 1 an</th><th></th></tr>${l.map((x) => { const at = (100 * (x.value - x.low)) / (x.high - x.low || 1); return `<tr data-tip="${esc(`${x.name}\nEntre ${num(x.low)} et ${num(x.high)} sur un an\nRelevé du ${day(x.at)}${x.help ? `\n${x.help}` : ""}`)}"><td>${esc(x.name)}</td><td class="n">${num(x.value)}${x.unit ? ` ${x.unit}` : ""}</td><td class="n mut">${x.month === null ? "" : signed(x.month)}</td><td><span class="reglette"><i style="left:${at.toFixed(0)}%"></i></span></td><td>${spark(x.line)}</td></tr>`; }).join("")}</table></div>`);
    });
    const gains = panel(q("gains"), "/t/gains", (d, el) => {
      const max = d.spans.map((_, j) => Math.max(1, ...d.rows.map((r) => Math.abs(r.values[j] ?? 0))));
      html(el, `<div class="scroll libre"><table class="cases"><tr><th></th>${d.spans.map((s) => `<th class="n">${esc({ "1 semaine": "1 sem.", "Depuis janvier": new Date().getFullYear() }[s] ?? s)}</th>`).join("")}</tr>${d.rows.map((r) => `<tr><th>${coin(r.id)} ${esc(r.name)}</th>${r.values.map((v, j) => `<td class="n" style="${tint(v, max[j])}">${v === null ? "-" : signed(v, 1)}</td>`).join("")}</tr>`).join("")}</table></div>`);
    });
    const cor = panel(q("cor"), "/t/correlations", (d, el) => {
      html(el, `<div class="scroll libre"><table class="cases"><tr><th></th>${d.names.map((n) => `<th class="n">${esc(n)}</th>`).join("")}</tr>${d.rows.map((r, i) => `<tr><th>${esc(d.names[i])}</th>${r.map((v, j) => (i === j ? `<td class="n mut">1</td>` : `<td class="n" style="${tint(v, 1, "139,108,255", "210,142,5")}">${v === null ? "-" : signed(v)}</td>`)).join("")}</tr>`).join("")}</table></div>`);
    });
    const coins = () => html(q("coin"), [["BTC", "Bitcoin"], ["ETH", "Ethereum"]].map(([k, t]) => `<button data-c="${k}" data-k="c${k}" aria-pressed="${k === coinId}">${t}</button>`).join("")), quiet = (p) => p.catch(() => {});
    root.addEventListener("click", (e) => { const m = e.target.closest("[data-m]"), c = e.target.closest("[data-c]"); if (m) { sel = m.dataset.m; html(q("mk"), pills(S.markets, sel)); quiet(rep()); } if (c) { coinId = c.dataset.c; coins(); quiet(vol()); } });
    coins();
    return { jobs: [[30 * MIN, rep], [10 * MIN, vol], [15 * MIN, taux], [HOUR, cot], [15 * MIN, ind], [MIN, gains], [30 * MIN, cor]], shell(s) { S = s; html(q("mk"), pills(S.markets, sel)); }, resize() { rep.again(); vol3.draw(); taux3.draw(); } };
  },
};

const MONTHS = ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."], WEEK = ["Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi", "Dimanche"];
export const seasons = {
  id: "saisons", name: "Saisons", icon: `<path d="M4 6h16v14H4zM4 10h16M8 3v4M16 3v4M8 14h2M14 14h2M8 17h2"/>`,
  start(root) {
    root.innerHTML = `<div class="tete"><h1>Saisons</h1><span class="choix" data-b="mk"></span></div>`
      + part("an", "Une année moyenne", "w8", "Le chemin moyen du prix depuis le 1er janvier, à côté de cette année. Ces habitudes sont faibles et changent : le passé ne garantit rien, et le bot ne s'en sert pas.")
      + part("jours", "Jours de la semaine", "w4", "Gain moyen de chaque jour.")
      + part("mois", "Mois par mois", "full", "") + part("table", "Toutes les années", "full", "");
    const q = finder(root);
    let S = null, sel = store.get("saisons", "or");
    const load = panel(q("an"), () => `/t/saisons?market=${sel}`, (d, el) => {
      const month = new Date().getMonth(), week = (i) => day(Date.UTC(d.year, 0, 1) + i * 7 * DAY, { day: "numeric", month: "long" });
      q("an-titre").textContent = `${d.from} à ${d.to}, et ${d.year}`;
      html(el, lines({ w: wide(el), h: 270, label: `Année moyenne et ${d.year}`, zero: true, format: (x) => `${num(x, 0)} %`, series: [{ name: "moyenne", color: C.sell, v: d.path }, { name: String(d.year), color: C.amber, v: d.now, wide: 2.4, end: true }], at: MONTHS.map((m, i) => [(Date.UTC(d.year, i, 15) - Date.UTC(d.year, 0, 1)) / (7 * DAY), m]), tip: (i) => `${week(i)}\nAnnée moyenne : ${signed(d.path[i], 1, " %")}${d.now[i] === undefined ? "" : `\n${d.year} : ${signed(d.now[i], 1, " %")}`}` }) + `<div class="lg mut"><span><i style="background:${C.sell}"></i>année moyenne (${d.from} à ${d.to})</span><span><i style="background:${C.amber}"></i>${d.year}</span></div>`);
      const days = d.days.map((x, i) => ({ ...x, i })).filter((x) => x.n > 20);
      html(q("jours"), bars({ w: wide(q("jours")), h: 270, digits: 2, label: "Gain moyen par jour de la semaine", items: days.map((x) => ({ name: WEEK[x.i].slice(0, 3), v: x.avg, tip: `${WEEK[x.i]}\n${signed(x.avg, 2, " %")} en moyenne\nGagnant ${num(x.won, 0)} % du temps, sur ${x.n} journées` })) }));
      q("mois-titre").textContent = "gain moyen, et sous le nom du mois la part d'années gagnantes";
      html(q("mois"), bars({ w: wide(q("mois")), h: 240, label: "Gain moyen par mois", items: d.months.map((x, i) => ({ name: MONTHS[i], sub: `${num(x.won, 0)} %`, v: x.avg, dim: i !== month, tip: `${MONTHS[i]}\n${signed(x.avg, 1, " %")} en moyenne\nGagnant ${num(x.won, 0)} % des années (${x.n})` })) }));
      const max = Math.max(5, ...d.years.flatMap((y) => y.months.map((x) => Math.abs(x ?? 0)))) * 0.6;
      html(q("table"), `<div class="scroll libre"><table class="cases"><tr><th>Année</th>${MONTHS.map((m) => `<th class="n">${m}</th>`).join("")}<th class="n">Total</th></tr>${d.years.map((y) => `<tr><th>${y.year}</th>${y.months.map((v) => `<td class="n" style="${tint(v, max)}">${v === null ? "" : signed(v, 1)}</td>`).join("")}<td class="n ${cls(y.total)}"><b>${signed(y.total, 1, " %")}</b></td></tr>`).join("")}</table></div>`);
    }, () => { for (const n of ["jours", "mois", "table"]) html(q(n), ""); });
    root.addEventListener("click", (e) => { const m = e.target.closest("[data-m]"); if (m) { sel = m.dataset.m; store.set("saisons", sel); html(q("mk"), pills(S.markets, sel)); load().catch(() => {}); } });
    return { jobs: [[6 * HOUR, load]], shell(s) { S = s; html(q("mk"), pills(S.markets, sel)); }, resize: () => load.again() };
  },
};

/** Pays montrés. La zone euro s'appelle XC à la Banque mondiale. */
const LANDS = ["US", "EU", "FR", "DE", "IT", "ES", "GB", "CH", "BE", "PT", "NL", "CA", "CN", "JP", "IN", "KR", "AU", "BR", "MX", "TR", "RU", "SA", "MA", "DZ", "TN", "ZA"], CHARTS = [["croissance", "Croissance", "du PIB, par an"], ["inflation", "Inflation", "hausse des prix, par an"], ["chomage", "Chômage", "part de la population active"], ["echanges", "Échanges avec l'étranger", "solde, en % du PIB"]];
export const countries = {
  id: "pays", name: "Pays", icon: `<path d="M5 21V4M5 4h13l-3 4.5 3 4.5H5"/>`,
  start(root) {
    root.innerHTML = `<div class="tete"><h1>Pays</h1><p class="mut">Chiffres de la Banque mondiale, une fois par an. Le dernier chiffre connu est affiché.</p></div><section class="p full"><div class="pays" data-b="liste"></div></section><div class="tete titre"><span data-b="nom"></span></div><div class="kpis six" data-b="kpis"></div><section class="p full"><h2>En clair</h2><div data-b="texte"></div></section>` + CHARTS.map(([k, t, u]) => `<section class="p w6"><div class="bar"><h2>${t}</h2><small class="mut">${u}</small></div><div data-b="${k}"></div></section>`).join("") + `<section class="p full"><h2>Actualités du pays</h2><div data-b="infos" class="colonnes"></div></section>`;
    const q = finder(root), names = new Intl.DisplayNames("fr", { type: "region" }), name = (c) => (c === "EU" ? "Zone euro" : names.of(c));
    let sel = store.get("pays", "FR"), F = null, seq = 0;
    const list = () => html(q("liste"), LANDS.concat(LANDS.includes(sel) ? [] : [sel]).map((c) => `<a href="#pays/${c}" data-k="${c}" aria-current="${c === sel}">${flag(c, 18)} ${esc(name(c))}</a>`).join(""));
    const big = (x) => { const [k, name] = x >= 1e9 ? [1e9, "milliard"] : [1e6, "million"]; return `${num(x / k, x < 10 * k ? 2 : 0)} ${name}${x >= 2 * k ? "s" : ""}`; };
    function draw() {
      list(); html(q("nom"), `${flag(sel, 30)} <b>${esc(name(sel))}</b>`);
      if (!F) return;
      const f = F[sel === "EU" ? "XC" : sel] ?? {}, last = (k) => f[k]?.at(-1), before = (k) => f[k]?.at(-2);
      const box = (k, t, text) => { const x = last(k), y = before(k); return `<div class="p kpi"><small>${t}${x ? `, ${x[0]}` : ""}</small><b>${x ? text(x[1]) : "-"}</b><small>${x && y && k !== "habitants" && k !== "pib" ? `${signed(x[1] - y[1], 1)} pt sur un an` : x && y ? `${signed((x[1] / y[1] - 1) * 100, 1, " %")} sur un an` : ""}</small></div>`; }, p = (v) => `${num(v, 1)} %`;
      html(q("kpis"), box("croissance", "Croissance", p) + box("inflation", "Inflation", p) + box("chomage", "Chômage", p) + box("echanges", "Échanges / PIB", (v) => signed(v, 1, " %")) + box("pib", "Richesse (PIB)", (v) => `${big(v)} $`) + box("habitants", "Habitants", big));
      html(q("texte"), `<p>${tell(f, name(sel)) || "Pas assez de chiffres pour ce pays."}</p>`);
      for (const [k, t] of CHARTS) {
        const el = q(k), l = f[k] ?? [], from = l[0]?.[0], n = l.length ? l.at(-1)[0] - from + 1 : 0, v = Array.from({ length: n }, (_, i) => l.find((x) => x[0] === from + i)?.[1] ?? null);
        html(el, n < 3 ? `<p class="mut attente">Pas de chiffre pour ce pays.</p>` : lines({ w: wide(el), h: 190, label: `${t}, ${name(sel)}`, zero: k !== "chomage", format: (x) => `${num(x, Math.abs(x) < 10 && x % 1 ? 1 : 0)} %`, series: [{ name: t, color: C.violet, v, end: true }], at: v.map((_, i) => [i, from + i]).filter(([, y]) => y % 5 === 0), tip: (i) => `${from + i} : ${v[i] === null ? "inconnu" : `${num(v[i], 1)} %`}` }));
      }
    }
    async function news() {
      const n = ++seq, code = sel; html(q("infos"), `<p class="mut">Je cherche les titres…</p>`);
      try { const d = await get(`/t/pays?code=${code}`); if (n === seq) html(q("infos"), d.news?.length ? newsList(d.news.slice(0, 12)) : `<p class="mut">Aucun titre récent trouvé.</p>`); } catch (e) { if (n === seq) html(q("infos"), `<p class="mut">Indisponible pour le moment. Je réessaie tout seul.</p>`); throw e; }
    }
    draw();
    return {
      jobs: [[6 * HOUR, async () => { try { F = await get("/t/chiffres"); draw(); } catch (e) { if (!F) html(q("texte"), `<p class="mut">Chiffres indisponibles pour le moment. Je réessaie tout seul.</p>`); throw e; } }], [10 * MIN, news]],
      arg(c) { if (!/^[A-Z]{2}$/.test(c) || c === sel) return; sel = c; store.set("pays", c); draw(); news().catch(() => {}); }, resize: draw,
    };
  },
};
/** Quelques phrases, faites seulement avec les chiffres affichés. */
export function tell(f, name) {
  const out = [], last = (k) => f[k]?.at(-1), mean = (k) => { const l = (f[k] ?? []).slice(-11, -1).map((x) => x[1]); return l.length >= 5 ? l.reduce((a, x) => a + x, 0) / l.length : null; }, p = (v) => `${num(v, 1)} %`;
  const g = last("croissance"), i = last("inflation"), c = last("chomage"), e = last("echanges");
  if (g) { const m = mean("croissance"); out.push(`En ${g[0]}, l'économie (${name}) a ${g[1] >= 0 ? "grandi" : "reculé"} de ${p(Math.abs(g[1]))}${m === null ? "" : `, ${Math.abs(g[1] - m) < 0.3 ? "comme" : g[1] > m ? "plus que" : "moins que"} sa moyenne des 10 années d'avant (${p(m)})`}.`); }
  if (i) out.push(`Les prix ont ${i[1] >= 0 ? "monté" : "baissé"} de ${p(Math.abs(i[1]))} en ${i[0]}${i[1] >= 1 && i[1] <= 3 ? ", proche des 2 % que visent la plupart des banques centrales" : i[1] > 3 ? ", au-dessus des 2 % que visent la plupart des banques centrales" : ", moins que les 2 % que visent la plupart des banques centrales"}.`);
  if (c) out.push(`${p(c[1])} des personnes qui veulent travailler étaient sans emploi en ${c[0]}.`);
  if (e) out.push(`Avec l'étranger, le pays a ${e[1] >= 0 ? "gagné plus qu'il n'a dépensé" : "dépensé plus qu'il n'a gagné"} : ${signed(e[1], 1, " %")} du PIB en ${e[0]}.`);
  return out.join(" ");
}
