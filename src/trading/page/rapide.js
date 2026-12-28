/** Écran « Compte rapide » : les deux bots de la vidéo de TradeIQ, leurs règles, ce qu'ils attendent, leurs trades et leurs tests. */
import { ago, C, cls, coin, day, esc, eur, get, hm, html, lasts, MONO, num, post, sheet, signed, two, when } from "./base.js";
import { box, buttons, closedTable, DAY, desk, deskHtml, goals, head, kpi, none, refusals, stake, stopText, tile } from "./comptes.js";
import { ring, rows } from "./courbes.js";
import { ticks } from "./graphe.js";

const ROLES = ["scanner", "analyste", "cerveau", "risque", "exécution"], ABOUT = { scanner: "Lit les prix", analyste: "Cherche les bougies d'élan", cerveau: "Fait passer l'examen de la semaine", risque: "Accepte ou refuse", "exécution": "Ouvre et ferme les trades" };
/** Chiffres annoncés par l'auteur : dans sa vidéo pour le bot 4 h, sur la page TradingView de son script pour le bot 1 h, car le fichier reçu s'arrête avant. */
const AUTHOR = { "4h": { design: "3,81", fresh: "2,52", twice: "2,17", others: "1,78 sur 9 marchés", won: "22 %", loss: "1,1", win: "11,2" }, "1h": { design: "1,44", fresh: "1,83", others: "1,19", won: "30 à 37 %" } };

/** Part des trades gagnants en mots : « environ 1 sur 4 ». */
export function oneIn(won, n) {
  if (!n) return "aucun trade";
  if (!won) return "aucun";
  return won * 1.5 > n ? `${won} sur ${n}` : `environ 1 sur ${Math.round(n / won)}`;
}
/** Prix que la bougie en cours doit dépasser en finissant, le plus proche d'abord. `gap` = chemin qu'il reste, en %. */
export function waits(lane, price) {
  if (!price) return [];
  return [[1, lane.buy], [-1, lane.sell]].filter(([, level]) => level !== null).map(([dir, level]) => ({ dir, level, gap: Math.max(0, dir * (level / price - 1) * 100) })).sort((a, b) => a.gap - b.gap);
}
/** Un marché vu par les deux bots : trade ouvert, ou chemin jusqu'au niveau le plus proche. `off` = aucun bot ne le suit. */
export function stand(m, S) {
  const mine = S.lanes.filter((l) => l.market === m.id), near = mine.flatMap((l) => waits(l, m.price)).sort((a, b) => a.gap - b.gap)[0];
  const held = mine.map((l) => { const t = S.open.find((x) => x.id === l.trade); return t && `${t.dir > 0 ? "acheté" : "vendu"} (${l.bot === "4h" ? "4 h" : "1 h"})`; }).filter(Boolean).join(", ");
  return { ...m, held, gap: near?.gap ?? null, down: near?.dir < 0, off: !S.rules.some((r) => r.markets.includes(m.id)) };
}
/** Ce que ce bot a fait sur ce marché en 2 ans. Un marché retiré n'est plus là que pour un trade encore ouvert. */
export const past = (lane, rule) => (!rule.markets.includes(lane.market) ? `<span class="mut">marché retiré</span><br><small class="mut">dernier trade ici</small>` : lane.exam?.n ? `<span class="${cls(lane.exam.r)}">${stake(lane.exam.r)}</span><br><small class="mut">${lane.exam.n} trades<span class="seul"> en 2 ans</span></small>` : `<span class="mut">aucun trade</span>`);

/** Le signal, dessiné comme dans la vidéo. */
const PAST = [[118, 106], [106, 112], [112, 101], [101, 109], [109, 116], [116, 104], [104, 98], [98, 107], [107, 113], [113, 119], [119, 110], [110, 102], [102, 108], [108, 114]];
const SIGNAL = `<svg class="signal" viewBox="0 0 330 158" role="img" aria-label="Dessin : une grande bougie blanche finit tout en haut, au-dessus du plus haut des 20 bougies d'avant">${PAST.map(([o, c], i) => { const x = 14 + i * 13, up = c < o, k = up ? C.up : C.down; return `<path d="M${x} ${Math.min(o, c) - 4}V${Math.max(o, c) + 5}" stroke="${k}"/><rect x="${x - 4}" y="${Math.min(o, c)}" width="8" height="${Math.abs(o - c)}" fill="${up ? C.deep : k}" stroke="${k}"/>`; }).join("")}
<path d="M4 92H206" stroke="${C.gold}" stroke-width="2"/><g class="halo"><path d="M206 24V132" stroke="#fff" stroke-width="1.6"/><rect x="200" y="31" width="12" height="94" fill="#fff"/></g><rect x="195" y="19" width="22" height="118" rx="2" fill="none" stroke="${C.up}"/>
<path d="M226 24h5M226 132h5M231 24V132" fill="none" stroke="${C.axis}"/><path d="M194 24h-8v27h8" fill="none" stroke="${C.axis}"/><text x="238" y="82">1. grande</text><text x="180" y="41" text-anchor="end">2. finit en haut</text><text x="4" y="84">3. dépasse cette ligne</text></svg>`;

const points = (l) => l.map(([t, v]) => `<div class="item"><div class="row fiche"><span class="mut">${t}</span><span>${v}</span></div></div>`).join("");
const TREND = { "4h": "prix au-dessus de la moyenne des 200 dernières bougies (EMA 200)", "1h": "dans le sens de la moyenne des 50 dernières journées (EMA 50)" };

export const fast = {
  id: "rapide", name: "Compte rapide", icon: `<path d="M13 2.5 5 13.5h6l-1 8 8-11h-6z"/>`,
  start(root) {
    root.innerHTML = head("Compte rapide", "Les deux bots de la vidéo de TradeIQ : un en bougies de 4 heures, un en bougies d'une heure.", `<button data-b="exam">Refaire l'examen</button>`) + `<div class="kpis" data-b="kpis"></div><div class="roles" data-b="roles" aria-label="Les 5 rôles du bot"></div>${deskHtml(false)}`
      + box("lanes", "Ce que les bots attendent", "full", "", none("Un trade s'ouvre quand une bougie finit au-dessus du niveau indiqué (ou en dessous pour une vente), qu'elle est assez grande et qu'elle finit tout au bout. Les autres conditions sont dans les règles, plus bas."))
      + `<section class="p w4"><h2>Le signal : la bougie d'élan</h2>${SIGNAL}<div class="item"><b>1. Elle est grande.</b><p>Du plus bas au plus haut, au moins 2 fois le mouvement moyen (2 ATR).</p></div><div class="item"><b>2. Elle finit forte.</b><p>Son dernier prix est dans le quart du haut.</p></div><div class="item"><b>3. Elle casse un plafond.</b><p>Elle finit au-dessus du plus haut des 20 bougies d'avant, la ligne dorée.</p></div><p class="mut">Pour une vente, tout est inversé. Le trade s'ouvre au premier prix d'après.</p></section>`
      + `<section class="p w4" data-b="r4h"></section><section class="p w4" data-b="r1h"></section>`
      + box("video", "Le test de la vidéo, refait sur de vrais prix", "full", `<span class="choix" data-b="which"></span>`)
      + box("btr", "Le compte entier sur le passé", "full", `<button data-b="bt">Refaire le test</button>`, none("Les deux bots ensemble, sur un seul compte de 10&nbsp;000&nbsp;€, avec les mêmes règles de risque qu'ici. Le test est refait avec un départ chaque année : un bon bot doit gagner à chaque fois."))
      + box("goals", "Prêt pour l'argent réel ?", "full")
      + `<section class="p w4"><div class="bar"><h2 data-b="cm"></h2><span class="sp"></span><button data-b="pm" aria-label="Mois précédent">‹</button><button data-b="nm" aria-label="Mois suivant">›</button></div><div class="cal" data-b="cal"></div></section>`
      + box("closed", "Trades terminés", "w8") + box("ref", "Trades refusés", "w4") + box("log", "Journal", "w8");
    for (const n of ["closed", "ref", "log"]) root.querySelector(`[data-b="${n}"]`).classList.add("scroll");
    const d = desk(root, false), { q } = d, month = new Date();
    let S = null, R = null, read, which = "4h"; // read = date du test affiché
    month.setDate(1);
    async function load() {
      S = await get("/state"); draw();
      if (read !== S.tested) { R = await get("/report"); read = S.tested; tests(); draw(); }
    }
    const market = (id) => S.markets.find((m) => m.id === id);
    function draw() {
      const stop = stopText(S), found = (id) => S.exam?.bots.find((b) => b.bot === id)?.normal, odds = (id) => { const t = found(id); return t ? oneIn(t.won, t.n) : "…"; };
      q("pause").textContent = S.paused ? "Reprendre" : "Pause"; q("exam").disabled = !S.ready; q("bt").disabled = !S.ready || S.testing !== null; q("bt").textContent = S.testing !== null ? `En cours : ${S.testing}` : "Refaire le test";
      html(q("etat"), stop ? `<span class="badge w">${stop}</span>` : "");
      html(q("kpis"), kpi("Compte fictif", eur(S.equity, false), `${eur(S.equity - S.start)} depuis le début, arrêt complet vers ${eur(S.peak * (1 - S.limits.stopPct / 100), false)}`) + kpi("Aujourd'hui", eur(S.today), `arrêt à −${S.limits.dayLossPct} % ; semaine ${eur(S.week)}, arrêt à −${S.limits.weekLossPct} %`, cls(S.today)) + kpi("Risqué en ce moment", eur(S.openRisk, false), `${num(S.limits.riskPct, 1)} % du compte par trade, ${S.limits.openRiskPct} % en tout au maximum`)
        + kpi("Trades gagnants", S.closedCount ? `${S.won} sur ${S.closedCount}` : "aucun trade", `attendu : ${odds("4h")} en 4 h, ${odds("1h")} en 1 h`) + kpi("Pertes de suite", String(S.proof.losses), !R ? "…" : S.proof.losses > R.streak ? `plus que dans le test : ${R.streak} au pire` : `${S.proof.losses > 1 ? "c'est normal : " : ""}jusqu'à ${R.streak} dans le test`));
      html(q("roles"), ROLES.map((r) => { const e = S.events.find((x) => x.role === r), on = e && S.now - e.at < 120_000; return `<div class="role ${on ? (e.bad ? "bad" : "on") : ""}"><b>${r}</b>${e ? `<time>${hm(e.at)}</time>` : ""}<p>${esc(e ? e.text : ABOUT[r])}</p></div>`; }).join(""));
      d.update({ ...S, markets: S.markets.map((m) => stand(m, S)) }); lanes(); rules(); cal(); ready();
      html(q("closed"), closedTable(S, false)); html(q("ref"), refusals(S));
      html(q("log"), `<table>${S.events.map((e) => `<tr><td class="mut st">${when(e.at)}</td><td class="cap">${e.role}</td><td class="${e.bad ? "neg" : ""}">${esc(e.text)}</td></tr>`).join("")}</table>`);
    }

    /** Un tableau par bot : les trades ouverts d'abord, puis les marchés les plus proches d'un signal. */
    function lanes() {
      html(q("lanes"), S.rules.map((r) => {
        const l = S.lanes.filter((x) => x.bot === r.id).map((x) => { const m = market(x.market); return { ...x, m, t: S.open.find((t) => t.id === x.trade), w: waits(x, m.price) }; }).sort((a, b) => Number(!!b.t) - Number(!!a.t) || (a.w[0]?.gap ?? 1e9) - (b.w[0]?.gap ?? 1e9));
        if (!l.length) return `<h3>${esc(r.name)}</h3>${none("Les prix sont en cours de chargement.")}`;
        const big = (x) => (x.m.price ? (100 * x.need) / x.m.price : 0), bar = (x, w) => `<div class="attend"><span>${w.dir > 0 ? "▲" : "▼"} ${w.dir > 0 ? "au-dessus de" : "en dessous de"} <b>${num(w.level, x.m.digits)}</b></span><span class="jauge"><i style="width:${Math.max(3, 100 - Math.min(100, (50 * w.gap) / (big(x) || 1)))}%"></i></span><span class="mut">${w.gap ? `${w.dir > 0 ? "+" : "−"}${num(w.gap, 2)} %` : "il y est"}</span></div>`;
        return `<h3>${esc(r.name)} <span class="mut">prochaine décision à ${hm(l[0].next)}, dans ${lasts(Math.max(0, Math.ceil((l[0].next - S.now) / 60_000)))}</span></h3><div class="scroll libre"><table class="voies"><tr><th>Marché</th><th>La bougie doit finir</th><th class="n">Taille voulue</th><th>Tendance</th><th>Dernière bougie d'élan</th><th class="n">Sur 2 ans</th></tr>${l.map((x) => `<tr><td class="st">${coin(x.market)} ${esc(x.m.name)}${x.m.open ? "" : ` <small class="mut">fermé</small>`}</td><td class="large">${x.t ? `<b class="${cls(x.t.pnl)}">${x.t.dir > 0 ? "▲ achat" : "▼ vente"} en cours, ${eur(x.t.pnl)}</b><br><small class="mut">sort sur une bougie d'élan ${x.t.dir > 0 ? "rouge" : "verte"}</small>` : x.w.map((w) => bar(x, w)).join("") || `<span class="mut">pas assez de recul</span>`}</td><td class="n"><span class="seul">taille voulue </span>${num(big(x), 2)} %</td><td class="st"><span class="seul">tendance </span>${x.trend > 0 ? `<span class="pos">▲</span> hausse` : x.trend < 0 ? `<span class="neg">▼</span> baisse` : "…"}</td><td class="large"><span class="seul">Dernière bougie d'élan : </span>${x.last ? `${x.last.dir > 0 ? "▲ verte" : "▼ rouge"}, ${ago(x.last.at, S.now)}<br><small class="mut">${x.last.missing.length ? esc(x.last.missing.join(", ")) : "toutes les conditions étaient là"}</small>` : "aucune"}</td><td class="n">${past(x, r)}</td></tr>`).join("")}</table></div>`;
      }).join(""));
    }
    /** Les règles de chaque bot, avec son dernier examen. */
    function rules() {
      for (const r of S.rules) {
        const e = S.exam?.bots.find((b) => b.bot === r.id), hour = r.id === "1h", names = r.markets.map((id) => market(id).name);
        html(q(`r${r.id}`), `<h2>${esc(r.name)}</h2><p class="tags"><span>${r.both ? "Achat et vente" : "Achat seulement"}</span><span>Stop ${num(r.stopAtr, r.stopAtr % 1 ? 1 : 0)} ATR</span><span>${hour ? "3 filtres" : "EMA 200"}</span></p>`
          + points([["Il parie", r.both ? "sur la hausse et sur la baisse" : "sur la hausse, jamais sur la baisse"], [hour ? "Filtre 1" : "Filtre", TREND[r.id]], ...(hour ? [["Filtre 2", "volume d'au moins 1,5 fois la moyenne"], ["Filtre 3", "jamais d'entrée le week-end"]] : []), ["Stop", `à ${num(r.stopAtr, r.stopAtr % 1 ? 1 : 0)} fois le mouvement moyen. Il ne bouge jamais`], ["Sortie", `une bougie d'élan ${r.both ? "dans l'autre sens" : "rouge"}. Pas d'objectif`], [`${names.length} marchés`, esc(names.join(", "))]])
          + (e ? `<p class="examen ${e.ok ? "" : "rate"}"><b>${e.ok ? "✔ Examen réussi" : "✖ Examen raté : il n'ouvre plus de trade"}</b><br>${stake(e.normal.r)} sur 2 ans, en ${e.normal.n} trades, frais compris. Avec des frais doublés : ${signed(e.twice.r, 1)}.</p>` : "") + `<p class="mut">Chaque semaine, il rejoue ses règles sur les 2 dernières années. S'il perd, il s'arrête tout seul jusqu'à ce qu'il gagne à nouveau.${S.exam ? ` Dernier examen : ${when(S.exam.at)}.` : ""}</p>`);
      }
    }
    function cal() {
      const y = month.getFullYear(), m = month.getMonth(), off = (new Date(y, m, 1).getDay() + 6) % 7, n = new Date(y, m + 1, 0).getDate();
      q("cm").textContent = month.toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
      let h = ["L", "M", "M", "J", "V", "S", "D"].map((x) => `<div class="h">${x}</div>`).join("") + `<div class="vide"></div>`.repeat(off);
      for (let i = 1; i <= n; i++) { const x = S.days[`${y}-${two(m + 1)}-${two(i)}`]; h += `<div class="${x ? (x.pnl >= 0 ? "g" : "r") : ""}" ${x ? `data-tip="${x.n} trade${x.n > 1 ? "s" : ""} : ${eur(x.pnl)}"` : ""}>${i}${x ? `<b>${x.pnl > 0 ? "+" : ""}${num(x.pnl, 0)} €</b>` : ""}</div>`; }
      html(q("cal"), h);
    }
    /** Ce qu'il reste à prouver avant de parler d'argent réel. Seuls comptent les trades ouverts avec ces règles. */
    function ready() {
      const P = S.proof, n = Math.floor((S.now - P.since) / DAY), left = n >= 14 && P.closed > 2 && P.closed < 100 ? Math.ceil(((100 / P.closed - 1) * n) / 30.4) : 0;
      html(q("goals"), goals([[R?.verdict === "solide", "Test solide sur le passé", R ? { perdant: "perdant", "pas prouvé": "pas encore prouvé", solide: "oui" }[R.verdict] : "pas encore fait"], [n >= 90, "3 mois de démo avec ces règles", `${n} jour${n > 1 ? "s" : ""} sur 90`], [P.closed >= 100, "100 trades en démo", `${P.closed} sur 100${left ? `, encore ${left > 24 ? "plus de 2 ans" : `${left} mois environ`} à ce rythme` : ""}`], [P.closed > 0 && P.gain > 0, "Démo gagnante", eur(P.gain)], [P.closed > 0 && !P.stops, "Aucun arrêt complet pendant la démo", P.stops ? `${P.stops} arrêt${P.stops > 1 ? "s" : ""}` : "aucun"]], "Le bot ne passera jamais en réel tout seul. Il faudra un compte chez un courtier, et ta demande."));
    }

    function tests() { if (R) { video(); report(); } else { html(q("video"), none("Le test se fait tout seul au premier démarrage. Il prend quelques secondes.")); html(q("btr"), none("Pas encore fait.")); } }
    /** Les chiffres de la vidéo, recalculés ici, bot par bot. */
    function video() {
      html(q("which"), R.figures.map((f) => `<button data-w="${f.bot}" data-k="w${f.bot}" aria-pressed="${f.bot === which}">Bot ${f.bot === "4h" ? "4 h" : "1 h"}</button>`).join(""));
      const f = R.figures.find((x) => x.bot === which), A = AUTHOR[which], n = f.fresh.n, others = S.markets.length - 5, rule = S.rules.find((r) => r.id === which), W = q("video").clientWidth || 900, third = Math.max(250, W > 860 ? (W - 220) / 2 - 24 : W - 8);
      const card = (name, t, sub, said) => `<div class="carte ${t.pf !== null && t.pf < 1 ? "bad" : ""}"><small>${name}</small><b>${t.pf === null ? "-" : num(t.pf)}</b><span>${sub}, ${t.n} trades${said ? `<br>auteur : ${said}` : ""}</span></div>`;
      html(q("video"), `<p class="mut">Le grand chiffre : gains divisés par pertes, frais compris (profit factor). Au-dessus de 1, le bot gagne. ${which === "4h" ? "Le forex est compté ici, comme dans la vidéo, pour pouvoir comparer. Ton bot 4 h, lui, l'évite : l'auteur le déconseille, et ici aussi il y perd dès que les frais doublent." : "La vidéo reçue s'arrête avant ce bot : les chiffres de l'auteur viennent de la page de son script."}</p>
        <div class="cartes">${card("Réglage, avant 2025", f.design, "5 marchés", A.design)}${card("Prix jamais vus, depuis 2025", f.fresh, "5 marchés", A.fresh)}${card("Frais doublés, depuis 2025", f.twice, "5 marchés", A.twice)}${card("Autres marchés, depuis 2025", f.others, `${others} marchés`, A.others)}</div>
        <div class="trio"><div class="centre">${ring({ part: n ? f.fresh.won / n : 0, label: `Trades gagnants depuis 2025 : ${f.fresh.won} sur ${n}`, big: `${n ? num((100 * f.fresh.won) / n, 0) : 0} %`, small: "gagnent" })}<b class="or">${oneIn(f.fresh.won, n)}</b><small class="mut">auteur : ${A.won}</small></div>
        <div><h3>Une perte et un gain, en moyenne</h3>${rows({ w: third, label: "Perte moyenne et gain moyen, en nombre de fois la mise", items: [{ name: "Perte", v: f.fresh.avgLoss, text: `${num(f.fresh.avgLoss, 1)} fois la mise` }, { name: "Gain", v: f.fresh.avgWin, text: `${signed(f.fresh.avgWin, 1)} fois la mise` }] })}<p class="mut">${A.win ? `Auteur : −${A.loss} et +${A.win}. ` : ""}Plus longue série de pertes : <b>${f.fresh.streak}</b>. Quelques gros gains paient toutes les petites pertes.</p></div>
        <div><h3>Chaque année, en nombre de fois la mise</h3>${rows({ w: third, label: "Résultat par année", items: f.years.map((y) => ({ name: String(y.year), v: y.r, text: signed(y.r, 0), tip: `${y.year} : ${stake(y.r)}\n${y.n} trades` })) })}<p class="mut">${which === "4h" ? `Sur ses ${rule.markets.length} marchés, sans le forex. ` : `Il ne suit que les ${rule.markets.length} marchés de la vidéo${f.others.pf !== null && f.others.pf < 1 ? " : sur les autres, il perd. " : ". "}`}Avec ta mise, 1 fois vaut environ ${num((S.equity * S.limits.riskPct) / 100, 0)} €.</p></div></div>
        <p class="mut note">L'auteur a aussi un bot 15 minutes, qu'il dit lui-même fragile. Essayé en décembre 2026 sur les vrais prix de Bitcoin, Ethereum et Solana, il perd depuis 2025 (0,94, et 0,69 avec des frais doublés) : il n'est donc pas installé.</p>`);
    }
    /** Pourquoi le test ne prouve rien, avec ses propres chiffres. */
    const doubts = () => [R.t < 2 && `la chance peut encore expliquer ce gain (preuve ${num(R.t, 1)}, il faut 2)`, R.starts.some((s) => s.pct <= 0) && "un départ au moins a perdu", R.starts.some((s) => s.stoppedAt) && "un départ au moins finit en arrêt complet", R.trades < 100 && "il y a trop peu de trades", R.starts.length < 4 && "il y a trop peu d'années de prix"].filter(Boolean).join(", ");
    function report() {
      const n = (x) => (x === null ? "-" : num(x)), gain = R.end - R.start, mx = Math.max(1, ...R.spread.map((s) => s.n)), why = Object.entries(R.refusals).sort((a, b) => b[1] - a[1]), date = (x) => day(x), edge = (x) => num(x, x % 1 ? 1 : 0), lab = (s) => (s.from <= -99 ? "perte pleine" : s.to <= 0 ? "petite perte" : s.to >= 99 ? `plus de ${edge(s.from)} fois` : `${edge(s.from)} à ${edge(s.to)} fois`), last = [...R.starts].sort((a, b) => b.from - a.from);
      html(q("btr"), `<div class="tiles">${tile(`${eur(R.start, false)} le ${date(R.from)}`, eur(R.end, false)) + tile("Résultat", signed((100 * gain) / R.start, 1, " %"), cls(gain)) + tile("Pire baisse", `−${num(R.maxDrawdownPct, 1)} %`) + tile("Pire journée", `${num(R.worstDay, 1)} %`) + tile("Trades gagnants", R.trades ? `${R.won} sur ${R.trades}` : "aucun") + tile("Gain moyen", eur(R.avgWin)) + tile("Perte moyenne", eur(R.avgLoss)) + tile("Profit factor", n(R.profitFactor)) + tile("Pertes de suite, au pire", R.streak) + tile("Trades ensemble, au plus", R.maxOpen) + R.bots.map((b) => tile(`Bot ${b.bot === "4h" ? "4 h" : "1 h"}`, eur(b.eur), cls(b.eur))).join("") + tile("Preuve (il faut 2)", R.t ? num(R.t, 1) : "-") + tile("Sharpe / Sortino", `${n(R.sharpe)} / ${n(R.sortino)}`) + tile("Achats / ventes", `${R.longs} / ${R.shorts}`)}</div>
        <p><b class="${R.verdict === "solide" ? "pos" : R.verdict === "perdant" ? "neg" : ""}">${{ perdant: "Perdant : ne passe pas en argent réel avec ces règles.", "pas prouvé": `Pas encore prouvé : ne passe pas en argent réel. Pourquoi : ${doubts()}.`, solide: "Solide sur le passé. À confirmer par 3 mois et 100 trades en démo avant de penser au réel." }[R.verdict]}</b> <span class="mut">${R.bestMonthsPct === null ? "" : `Les 2 meilleurs mois font ${num(R.bestMonthsPct, 0)} % du gain. `}${R.stoppedAt ? `Arrêt complet le ${date(R.stoppedAt)} : le test s'arrête là, car le vrai bot attendrait ta décision. ` : R.lastTradeAt && R.to - R.lastTradeAt > 60 * DAY ? `Attention : aucun trade depuis le ${date(R.lastTradeAt)}. ` : ""}Calculé le ${when(R.at)}.${why.length ? ` Trades refusés : ${why.map(([k, x]) => `${esc(k)} (${x})`).join(", ")}.` : ""}</span></p>
        <div class="deux"><div><p data-b="tip2" class="petit"></p><canvas data-b="eq" class="courbe" role="img" aria-label="Valeur du compte pendant le test"></canvas></div><div><p class="mut">Nombre de trades selon le gain, en nombre de fois la mise</p>${R.spread.map((s) => `<div class="hb"><span>${lab(s)}</span><i class="${s.to <= 0 ? "b" : ""}" style="width:${(100 * s.n) / mx}%"></i><span>${s.n}</span></div>`).join("")}</div></div>
        <h3>Et avec un autre départ ?</h3><div class="scroll libre"><table><tr><th>Départ</th><th class="n">Durée</th><th class="n">Résultat</th><th class="n">Pire baisse</th><th class="n">Trades</th><th>Arrêt complet à −${S.limits.stopPct} %</th></tr>${last.map((x) => `<tr><td>${date(x.from)}${x.from === R.from ? " (détaillé ci-dessus)" : ""}</td><td class="n">${num((R.to - x.from) / 2_629_800_000, 0)} mois</td><td class="n ${cls(x.pct)}">${signed(x.pct, 1, " %")}</td><td class="n">−${num(x.drawdownPct, 1)} %</td><td class="n">${x.trades}</td><td>${x.stoppedAt ? date(x.stoppedAt) : "non"}</td></tr>`).join("")}</table></div><p class="mut note">L'or, le forex et les indices n'entrent dans le test qu'à partir de 2024 : aucune source gratuite ne donne leurs heures plus loin. Avant, il n'y a que les 3 cryptos. Une journée peut baisser plus que l'arrêt à −${S.limits.dayLossPct} % : un gain pas encore encaissé qui recule ne compte pas comme une perte. Le passé ne garantit rien.</p>
        <h3>Les 5 pires pertes</h3><div class="scroll libre"><table><tr><th>Date</th><th>Marché</th><th>Bot</th><th>Sortie</th><th class="n">Perte</th><th class="n">Fois la mise</th></tr>${R.worst.map((x) => `<tr><td>${date(x.at)}</td><td>${esc(x.market)}</td><td>${esc(x.method)}</td><td>${esc(x.why)}</td><td class="n neg">${eur(x.pnl)}</td><td class="n neg">${signed(x.r, 1)}</td></tr>`).join("")}</table></div>`);
      curve();
    }
    function curve(hover) {
      const cv = q("eq"); if (!cv || !R) return;
      const { g, w, h } = sheet(cv), c = R.curve, first = Math.min(...R.starts.map((s) => s.from)), v = R.starts.flatMap((s) => s.curve.map((x) => x[1])); let lo = Math.min(...v), hi = Math.max(...v);
      const p = (hi - lo) * 0.08 || 1; lo -= p; hi += p; g.font = `11px ${MONO}`; g.textBaseline = "middle";
      const X = (t) => 6 + ((t - first) / (R.to - first)) * (w - 82), Y = (x) => 8 + ((hi - x) / (hi - lo)) * (h - 34);
      for (const x of ticks(lo, hi, 4)) { const y = Y(x); g.strokeStyle = C.grid; g.beginPath(); g.moveTo(0, y); g.lineTo(w - 72, y); g.stroke(); g.fillStyle = C.mut; g.fillText(`${num(x, 0)} €`, w - 66, y); }
      for (let i = 1; i < 4; i++) { const t = first + ((R.to - first) * i) / 4; g.fillText(day(t, { month: "short", year: "2-digit" }), X(t) - 24, h - 10); }
      g.strokeStyle = "#5d5b74"; g.setLineDash([3, 4]); g.beginPath(); g.moveTo(0, Y(R.start)); g.lineTo(w - 72, Y(R.start)); g.stroke(); g.setLineDash([]);
      const line = (l, color, lw) => { g.strokeStyle = color; g.lineWidth = lw; g.beginPath(); l.forEach((x, i) => (i ? g.lineTo(X(x[0]), Y(x[1])) : g.moveTo(X(x[0]), Y(x[1])))); g.stroke(); };
      R.starts.filter((s) => s.from !== R.from).forEach((s) => line(s.curve, "#66647e", 1.2)); line(c, C.violet, 2);
      const k = hover ?? c.length - 1;
      html(q("tip2"), `${day(c[k][0])} : ${eur(c[k][1], false)} <span class="mut">(violet : départ détaillé, gris : les autres départs)</span>`);
      if (hover !== undefined) { g.fillStyle = "#fff"; g.beginPath(); g.arc(X(c[k][0]), Y(c[k][1]), 4, 0, 7); g.fill(); }
      cv.onpointermove = (e) => { const t = first + ((e.offsetX - 6) / (w - 82)) * (R.to - first); let k = c.findIndex((x) => x[0] >= t); if (k < 0) k = c.length - 1; if (k && t - c[k - 1][0] < c[k][0] - t) k--; curve(k); }; cv.onpointerleave = () => curve();
    }
    buttons(d, "", "Compte rapide", () => S, load);
    q("exam").onclick = () => post("exam", load); q("bt").onclick = (e) => { e.target.disabled = true; e.target.textContent = "En cours…"; post("backtest", load); };
    q("which").onclick = (e) => { const b = e.target.closest("[data-w]"); if (b) { which = b.dataset.w; video(); } };
    q("pm").onclick = () => { month.setMonth(month.getMonth() - 1); cal(); }; q("nm").onclick = () => { month.setMonth(month.getMonth() + 1); cal(); };
    return { jobs: [[3000, load], ...d.jobs], arg: d.arg, resize() { d.resize(); if (R && S) video(); curve(); } };
  },
};
