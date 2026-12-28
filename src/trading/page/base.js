/** Outils communs à tous les écrans : textes, nombres, lecture des données, dessin. */
export const $ = (id) => document.getElementById(id);
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const two = (n) => String(n).padStart(2, "0");
const formats = new Map();
export function num(x, d = 2) {
  if (!formats.has(d)) formats.set(d, new Intl.NumberFormat("fr-FR", { minimumFractionDigits: d, maximumFractionDigits: d }));
  // Vrai signe moins, et jamais de « −0,00 ».
  const s = formats.get(d).format(x + 0);
  return x < 0 ? (/[1-9]/.test(s) ? s.replace("-", "−") : s.slice(1)) : s;
}
export const signed = (x, d = 2, unit = "") => { const s = num(x, d); return `${x > 0 && /[1-9]/.test(s) ? "+" : ""}${s}${unit}`; };
export const eur = (x, sign = true) => (sign ? signed(x, 2, " €") : `${num(x)} €`);
/** Résultat d'un trade, en % de la somme risquée. */
export const pct = (r) => signed(100 * r, 0, " %");
export const cls = (x) => (x > 0.004 ? "pos" : x < -0.004 ? "neg" : "");
export const arrow = (x) => (x > 0 ? "▲" : x < 0 ? "▼" : "•");
export const when = (t) => { const d = new Date(t); return `${two(d.getDate())}/${two(d.getMonth() + 1)} ${two(d.getHours())}:${two(d.getMinutes())}`; };
export const hm = (t) => when(t).slice(6);
export const day = (t, o) => new Date(t).toLocaleDateString("fr-FR", o);
export const ago = (t, now = Date.now()) => { const m = Math.max(0, Math.round((now - t) / 60_000)); return m < 1 ? "à l'instant" : m < 60 ? `il y a ${m} min` : m < 1440 ? `il y a ${Math.floor(m / 60)} h` : `il y a ${Math.floor(m / 1440)} j`; };
/** Durée courte : 45 min, 3 h 05, 2 j 4 h. */
export const lasts = (min) => (min < 60 ? `${min} min` : min < 1440 ? `${Math.floor(min / 60)} h ${two(min % 60)}` : `${Math.floor(min / 1440)} j ${Math.floor((min % 1440) / 60)} h`);

/** Couleurs des dessins, vérifiées pour les daltoniens sur ce fond. */
export const C = { bg: "#07070c", card: "#0b0b12", deep: "#08080e", grid: "#181823", axis: "#3a394c", ink: "#ececf4", mut: "#9a9ab2", acc: "#7c5cff", violet: "#a996ff", cy: "#5fc9f3", up: "#3ddc84", down: "#ff5d6c", warn: "#f2c14e", gold: "#ffdf70", blue: "#338ced", amber: "#d28e05", pink: "#e24d8b", buy: "#00a888", sell: "#9887ef" };
export const MONO = "'JetBrains Mono',ui-monospace,Consolas,monospace";

const drawn = new WeakMap();
/** Remplace le contenu seulement s'il a changé : la position de lecture et le bouton choisi au clavier restent. */
export function html(el, text) {
  if (!el || drawn.get(el) === text) return false;
  const active = document.activeElement, key = active && el.contains(active) ? active.getAttribute("data-k") : null;
  el.innerHTML = text; drawn.set(el, text);
  if (key) el.querySelector(`[data-k="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
  return true;
}

let failedAt = 0;
/** Message d'erreur en haut de la page. `sticky` le garde affiché 8 secondes au moins. */
export function fail(text, sticky = false) {
  if (!text && Date.now() - failedAt < 8000) return;
  if (sticky) failedAt = Date.now();
  $("err").textContent = text || ""; $("err").style.display = text ? "block" : "none";
}
const DOWN = "Le bot ne répond pas. Vérifie que sa fenêtre est ouverte.";
async function ask(path, options) {
  let r;
  try { r = await fetch(path, options); } catch { fail(DOWN); throw new Error(DOWN); }
  if (r.status === 401) { location.reload(); throw new Error("Code d'accès manquant."); }
  if (!r.ok) throw Object.assign(new Error((await r.text()).slice(0, 200) || "Erreur"), { refused: true });
  return r.json();
}
export async function get(path) { const d = await ask(path); fail(""); return d; }
/** Bouton : l'action part, puis `then` relit l'état. Un refus est affiché. */
export async function post(path, then) { try { await ask(`/${path}`, { method: "POST", headers: { "x-bot": "1" } }); } catch (e) { fail(e.message, true); } await then?.(); }

/** Panneau avec sa propre source : en panne, il le dit et laisse les autres marcher. `path` peut changer d'un appel à l'autre, `clear` efface les dessins posés à côté de `el`. */
export function panel(el, path, draw, clear) {
  let asked = 0, shown = null, last;
  const load = async () => {
    const n = ++asked, p = typeof path === "function" ? path() : path;
    if (shown !== p) html(el, `<p class="mut attente">Je charge…</p>`);
    try {
      const d = await get(p);
      if (n !== asked) return;
      if (shown !== p) html(el, "");
      shown = p; last = d; draw(d, el);
    } catch (e) {
      if (n !== asked) return;
      // Le bot fermé, la page garde ses derniers chiffres sous le message rouge. La source en panne, ils seraient trop vieux.
      if (shown !== p || e.refused) { shown = null; clear?.(); html(el, `<p class="mut attente">Indisponible pour le moment. Je réessaie tout seul.<br><small>${esc(e.message)}</small></p>`); }
      throw e; // le cadre réessaiera dans une minute
    }
  };
  /** Même contenu, après un changement de taille de la fenêtre. */
  load.again = () => { if (shown !== null) draw(last, el); };
  return load;
}

/** Prépare un dessin net sur tous les écrans, et rend ses dimensions. */
export function sheet(cv) {
  const w = cv.clientWidth, h = cv.clientHeight, r = devicePixelRatio || 1, W = Math.round(w * r), H = Math.round(h * r);
  if (cv.width !== W) cv.width = W;
  if (cv.height !== H) cv.height = H;
  const g = cv.getContext("2d"); g.setTransform(r, 0, 0, r, 0, 0); g.clearRect(0, 0, w, h);
  return { g, w, h };
}

let flags = null;
/** Drapeaux, lus une seule fois. */
export async function loadFlags() { try { flags ??= await get("/page/drapeaux.json"); } catch { /* la page marche sans */ } }
export const flag = (code, size = 16) => (flags?.[code] ? `<img class="drapeau" alt="" width="${size}" height="${size}" src="data:image/svg+xml,${encodeURIComponent(flags[code])}">` : "");
const COINS = { or: ["Au", "#e0b040"], argent: ["Ag", "#b9bfd0"], petrole: ["P", "#8a8aa3"], btc: ["₿", "#f7931a"], eth: ["Ξ", "#8ea2ff"], sol: ["S", "#36d6b0"] }, LANDS = { eurusd: "EU", gbpusd: "GB", usdjpy: "JP", nasdaq: "US", sp500: "US" };
/** Petit signe rond d'un marché. */
export const coin = (id) => (LANDS[id] ? flag(LANDS[id], 18) : COINS[id] ? `<i class="jeton" style="color:${COINS[id][1]}">${COINS[id][0]}</i>` : "");

export const newsList = (l, more = () => "") => l.map((n) => `<div class="item"><a href="${esc(n.link)}" target="_blank" rel="noopener noreferrer">${esc(n.title)}</a><p>${more(n)}${esc(n.source)}, ${ago(n.at)}${n.lang === "en" ? ", en anglais" : ""}</p></div>`).join("");

/** Bulle d'aide : tout élément avec `data-tip` l'affiche sous le doigt, la souris ou le clavier. */
export function bubble() {
  const box = $("bulle");
  let from = null;
  const hide = () => { from = null; box.hidden = true; };
  const put = (x, y) => { box.style.left = `${Math.max(6, Math.min(innerWidth - box.offsetWidth - 6, x + 14))}px`; box.style.top = `${y + box.offsetHeight + 22 > innerHeight ? Math.max(6, y - box.offsetHeight - 12) : y + 16}px`; };
  const show = (el, x, y) => { const text = el.getAttribute("data-tip"); if (!text) return hide(); if (box.textContent !== text) box.textContent = text; box.hidden = false; from = el; put(x, y); };
  document.addEventListener("pointermove", (e) => { const el = e.target.closest?.("[data-tip]"); el ? show(el, e.clientX, e.clientY) : from && hide(); });
  document.addEventListener("pointerdown", (e) => { const el = e.target.closest?.("[data-tip]"); el ? show(el, e.clientX, e.clientY) : hide(); });
  document.addEventListener("focusin", (e) => { const el = e.target.closest?.("[data-tip]"); if (el?.matches(":focus-visible")) { const r = el.getBoundingClientRect(); show(el, r.left, r.bottom - 8); } else if (from) hide(); });
  document.addEventListener("scroll", hide, true); document.documentElement.addEventListener("pointerleave", hide);
}
export const store = {
  get(key, otherwise) { try { return JSON.parse(localStorage.getItem(`bot.${key}`)) ?? otherwise; } catch { return otherwise; } },
  set(key, value) { try { localStorage.setItem(`bot.${key}`, JSON.stringify(value)); } catch { /* navigation privée */ } },
};
