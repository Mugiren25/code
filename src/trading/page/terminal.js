/** Cadre du terminal : horloges, bande rouge, menu, prix qui défilent, et choix de l'écran. */
import { $, ago, arrow, bubble, cls, coin, esc, eur, fail, get, html, lasts, loadFlags, num, signed, two } from "./base.js";
import { slow } from "./comptes.js";
import { countries, quant, seasons } from "./ecrans.js";
import { globe } from "./globe.js";
import { charts } from "./graphiques.js";
import { fast } from "./rapide.js";

const SCREENS = [globe, charts, quant, seasons, countries, fast, slow], MIN = 60_000;
/** Pays dont les annonces bougent directement tes marchés. */
const OURS = { US: "États-Unis", EU: "zone euro", GB: "Royaume-Uni", JP: "Japon" };
let S = null, titles = [], rates = [], releases = [], current = null;
const built = new Map();

// --- Horloges : heures habituelles des Bourses, sans les jours fériés.
const PLACES = [["Tokyo", "Asia/Tokyo", 540, 930], ["Londres", "Europe/London", 480, 990], ["New York", "America/New_York", 570, 960]].map(([name, zone, open, close]) => ({ name, open, close, format: new Intl.DateTimeFormat("en-GB", { timeZone: zone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) }));
const WEEK = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
function clock(p, now) {
  const x = Object.fromEntries(p.format.formatToParts(now).map((y) => [y.type, y.value])), d = WEEK.indexOf(x.weekday), m = Number(x.hour) * 60 + Number(x.minute), open = d < 5 && m >= p.open && m < p.close;
  let days = 0;
  if (!open) while ((d + days) % 7 > 4 || (days === 0 && m >= p.open)) days++;
  return { time: `${x.hour}:${x.minute}`, open, left: open ? p.close - m : days * 1440 + p.open - m };
}
function clocks() {
  const now = new Date();
  html($("horloges"), PLACES.map((p) => { const c = clock(p, now); return `<span class="${c.open ? "ouvert" : ""}" title="Bourse de ${p.name}, ${two(Math.floor(p.open / 60))}:${two(p.open % 60)} à ${two(Math.floor(p.close / 60))}:${two(p.close % 60)}, heure locale, hors jours fériés"><i></i><em>${p.name}</em> <b>${c.time}</b> <small>${c.open ? "ferme" : "ouvre"} dans ${lasts(c.left)}</small></span>`; }).join(""));
}

// --- Bande rouge : les alertes du bot reviennent souvent, les titres défilent entre elles.
let place = 0, moved = 0, held = false;
const STATES = { "arrêt complet": "arrêt complet, le compte a perdu 10 % depuis son plus haut", "arrêt de la semaine": "arrêt jusqu'à lundi, perte de la semaine atteinte", "arrêt du jour": "arrêt jusqu'à demain, perte du jour atteinte" };
function messages() {
  const now = Date.now(), urgent = [];
  if (S) {
    for (const a of S.accounts) if (STATES[a.state]) urgent.push({ kind: "ALERTE", text: `${a.name} : ${STATES[a.state]}`, link: `#${a.id}` });
    if (S.slowProblem) urgent.push({ kind: "ALERTE", text: `Compte lent : ${S.slowProblem}`, link: "#lent" });
    const lost = S.markets.filter((m) => m.problem).map((m) => m.name);
    if (lost.length === S.markets.length) urgent.push({ kind: "ALERTE", text: "Aucun prix reçu. Vérifie ta connexion internet : le bot réessaie tout seul.", link: "#rapide" });
    else if (!S.ready) urgent.push({ kind: "DÉMARRAGE", text: "Le bot charge les prix passés, puis passe son examen. Compte une minute.", link: "#rapide" });
    else if (lost.length) urgent.push({ kind: "ALERTE", text: `Prix indisponible : ${lost.join(", ")}`, link: "#rapide" });
  }
  for (const r of releases) if (r.timed && OURS[r.country] && r.at > now && r.at - now < 60 * MIN) urgent.push({ kind: "ANNONCE", text: `${r.name} (${OURS[r.country]}) dans ${lasts(Math.ceil((r.at - now) / MIN))} : les prix peuvent bouger fort`, link: "#globe" });
  if (!titles.length || (S && !S.ready)) return urgent; // au démarrage, le message reste affiché
  return titles.flatMap((n, i) => [...(i % 3 ? [] : urgent), { kind: "INFO", text: n.title, link: n.link, note: `${n.source}, ${ago(n.at, now)}` }]);
}
function banner(step = 0) {
  const l = messages();
  if (step) { place += step; moved = Date.now(); }
  if (!l.length) return html($("bande"), `<b class="info">INFO</b><span>Je cherche les titres du jour…</span>`);
  const x = l[((place % l.length) + l.length) % l.length], out = x.link.startsWith("http");
  html($("bande"), `<b class="${x.kind === "INFO" ? "info" : "alerte"}">${x.kind}</b><a href="${esc(x.link)}"${out ? ` target="_blank" rel="noopener noreferrer"` : ""}>${esc(x.text)}</a><small>${esc(x.note ?? "")}</small><button data-k="avant" data-pas="-1" aria-label="Message précédent">‹</button><button data-k="apres" data-pas="1" aria-label="Message suivant">›</button>`);
}
function startBanner() {
  const el = $("bande");
  el.onclick = (e) => { const b = e.target.closest("[data-pas]"); if (b) { banner(Number(b.dataset.pas)); moved = Date.now() + 20_000; } };
  el.onpointerenter = () => { held = true; }; el.onpointerleave = () => { held = false; };
  el.addEventListener("focusin", (e) => { if (e.target.matches(":focus-visible")) held = true; }); el.addEventListener("focusout", () => { held = false; });
}

// --- Prix qui défilent en bas.
let track = "";
function ticker() {
  if (!S) return;
  const items = [...S.markets.map((m) => ({ id: m.id, name: m.name, value: m.price === null ? "…" : num(m.price, m.digits), move: m.change, text: m.change === null ? "" : `${arrow(m.change)} ${num(Math.abs(m.change))} %` })),
    ...rates.filter((r) => ["vix", "us10a", "dollar"].includes(r.id)).map((r) => ({ id: r.id, name: { vix: "VIX (peur)", us10a: "Taux US 10 ans", dollar: "Dollar" }[r.id], value: `${num(r.value)}${r.unit ? ` ${r.unit}` : ""}`, move: r.day, text: r.day === null ? "" : `${arrow(r.day)} ${num(Math.abs(r.day))}` }))];
  const el = $("defile"), key = items.map((x) => x.id).join();
  if (key !== track) {
    track = key;
    const list = (copy) => `<ul${copy ? ` aria-hidden="true"` : ""}>${items.map((x) => `<li data-i="${x.id}">${coin(x.id)}<span>${esc(x.name)}</span><b></b><i></i></li>`).join("")}</ul>`;
    el.innerHTML = `<div class="piste" style="animation-duration:${items.length * 5}s">${list(false)}${list(true)}</div>`;
  }
  for (const x of items) for (const li of el.querySelectorAll(`[data-i="${x.id}"]`)) {
    const b = li.children[li.children.length - 2], i = li.lastElementChild;
    if (b.textContent !== x.value) b.textContent = x.value;
    if (i.textContent !== x.text) { i.textContent = x.text; i.className = cls(x.move ?? 0); }
  }
}

function accounts() {
  html($("comptes"), S.accounts.map((a) => `<a href="#${a.id}" data-k="${a.id}" class="${STATES[a.state] ? "arret" : ""}" title="${esc(`${a.name} : ${eur(a.today)} aujourd'hui, ${a.open} trade(s) ouvert(s)${a.state ? `, ${a.state}` : ""}`)}"><small>${a.id === "lent" ? "Lent" : "Rapide"}${a.state ? (a.state === "en pause" ? " ⏸" : " ⛔") : ""}</small><b>${eur(a.equity, false)}</b><i class="${cls(a.today)}">auj. ${signed(a.today)}</i></a>`).join(""));
}

// --- Écrans : construits à la première visite, puis seulement montrés et cachés.
function menu() {
  html($("menu"), SCREENS.map((s) => `<a href="#${s.id}" data-k="${s.id}"${s === current?.screen ? ` aria-current="page"` : ""}><svg viewBox="0 0 24 24" aria-hidden="true">${s.icon}</svg><span>${s.name}</span></a>`).join(""));
}
function route() {
  const [id, arg = ""] = location.hash.slice(1).split("/"), screen = SCREENS.find((s) => s.id === id) ?? SCREENS[0];
  if (current?.screen !== screen) {
    if (current) { current.root.hidden = true; current.api.hide?.(); }
    if (!built.has(screen.id)) {
      const root = document.createElement("section");
      root.className = `ecran ${screen.id}`; root.setAttribute("aria-label", screen.name);
      if (current) current.root.hidden = true;
      $("ecran").append(root);
      built.set(screen.id, { screen, root, api: screen.start(root), last: [], busy: [] });
    }
    current = built.get(screen.id); current.root.hidden = false;
    $("ecran").scrollTop = 0; document.title = `${screen.name}, bot de trading (démo)`;
    menu(); current.api.show?.();
  }
  current.api.arg?.(decodeURIComponent(arg));
  if (S) current.api.shell?.(S);
  run();
}

/** Lectures du cadre, puis celles de l'écran affiché. Rien n'est demandé quand l'onglet est caché. */
const frame = { last: [], busy: [], api: { jobs: [
  [5000, async () => { S = await get("/terminal"); accounts(); ticker(); banner(); current?.api.shell?.(S); }],
  [5 * MIN, async () => { titles = await get("/t/titres"); banner(); }],
  [15 * MIN, async () => { rates = await get("/t/taux"); ticker(); }],
  [30 * MIN, async () => { releases = await get("/t/annonces"); banner(); }],
] } };
function run() {
  if (document.hidden) return;
  const now = Date.now();
  for (const o of [frame, current]) o?.api.jobs?.forEach(([ms, job], i) => {
    // Une lecture encore en cours n'est pas doublée, sauf si elle traîne depuis 30 secondes. Une lecture ratée est refaite une minute après.
    if (now - (o.last[i] ?? 0) < (o.busy[i] ? Math.max(ms, 30_000) : ms)) return;
    o.last[i] = now; o.busy[i] = true;
    Promise.resolve().then(job).catch(() => { o.last[i] = Date.now() - ms + Math.min(ms, MIN); }).finally(() => { o.busy[i] = false; });
  });
}

bubble(); startBanner(); clocks(); menu();
addEventListener("hashchange", route);
let resized = 0;
addEventListener("resize", () => { cancelAnimationFrame(resized); resized = requestAnimationFrame(() => current?.api.resize?.()); });
document.addEventListener("visibilitychange", run);
setInterval(() => { if (document.hidden) return; clocks(); if (!held && Date.now() - moved > 9000) banner(1); run(); }, 1000);
await loadFlags();
route();
fail("");
