/** Page locale du bot de trading, visible seulement depuis cet ordinateur. */
import { execFile } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { extname, join } from "node:path";
import { allowed } from "../web.ts";
import type { Frame, TradingBot } from "./bot.ts";
import type { Terminal } from "./terminal.ts";

/** Code d'accès de la page, gardé d'un démarrage à l'autre pour ne pas déconnecter le navigateur. */
export function accessCode(path: string): string {
  if (existsSync(path)) { const c = readFileSync(path, "utf8").trim(); if (/^[0-9a-f]{16}$/.test(c)) return c; }
  const code = randomBytes(8).toString("hex");
  writeFileSync(path, code, { mode: 0o600 });
  return code;
}
/** Laisse une trace tant que le bot tourne. Si elle est encore là au démarrage, il s'était arrêté brutalement. */
export function markRunning(path: string): { crashed: boolean; clean: () => void } {
  const crashed = existsSync(path);
  writeFileSync(path, "");
  return { crashed, clean: () => rmSync(path, { force: true }) };
}
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const FRAMES = ["1m", "5m", "15m", "1h", "4h", "1j", "lent"];
/** Fichiers de la page. Seuls ceux-là peuvent être demandés, par leur nom exact. */
const PAGE = join(import.meta.dirname, "page"), TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8", ".txt": "text/plain; charset=utf-8", ".woff2": "font/woff2" };
const FILES = new Set(readdirSync(PAGE).filter((f) => TYPES[extname(f)])), COUNTRIES = Object.keys(JSON.parse(readFileSync(join(PAGE, "monde.json"), "utf8")));
const COOKIE = "bot_trading";
const LOGIN = `<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Bot de trading</title><style>
:root{color-scheme:dark}body{margin:0;min-height:100vh;display:grid;place-content:center;justify-items:center;gap:16px;padding:20px;box-sizing:border-box;text-align:center;background:radial-gradient(circle at 50% 38%,#1a1238,#07070c 62%);color:#ececf4;font:15px/1.5 system-ui}
i{width:62px;height:62px;border-radius:50%;background:radial-gradient(circle at 35% 30%,#b9a7ff,#6a48ff 55%,#2b1a80);box-shadow:0 0 48px #7c5cff99}h1{margin:0;font:600 15px ui-monospace,Consolas,monospace;letter-spacing:.22em;text-transform:uppercase}p{margin:0;max-width:330px;color:#9a9ab2}form{display:flex;gap:8px}
input,button{font:15px ui-monospace,Consolas,monospace;padding:10px 13px;border-radius:6px;border:1px solid #3a394c;background:#0b0b12;color:#ececf4}input{width:190px;letter-spacing:.08em}button{cursor:pointer;background:#7c5cff;border-color:#7c5cff;color:#fff}:focus-visible{outline:2px solid #a996ff;outline-offset:2px}
</style><body><i></i><h1>Code d'accès</h1><form action="/"><input name="code" autofocus autocomplete="off" aria-label="Code d'accès"><button>Ouvrir</button></form><p>Il est écrit dans la fenêtre noire du bot, sur cet ordinateur.</p></body></html>`;

export function serveTrading(port: number, bot: TradingBot, log: (t: string) => void, code: string, t?: Terminal): Server {
  const { slow } = bot;
  const posts: Record<string, () => unknown> = {
    pause: () => bot.setPaused(true), resume: () => bot.setPaused(false), closeall: () => bot.closeAll(), learn: () => bot.learn(), backtest: () => bot.backtest(),
    ...(slow && { "lent/pause": () => slow.setPaused(true), "lent/resume": () => slow.setPaused(false), "lent/closeall": () => slow.closeAll() }),
  };
  /** Écrans du terminal. Chaque panneau a son adresse : une source en panne ne bloque pas les autres. */
  const views: Record<string, (q: (name: string) => string) => unknown> = t ? {
    titres: () => t.headlines(), globe: () => t.globe(COUNTRIES), annonces: () => t.calendar(), pays: (q) => t.country(q("code")), chiffres: () => t.figures(),
    repartition: (q) => t.distribution(q("market")), saisons: (q) => t.seasons(q("market")), gains: () => t.gains(), correlations: () => t.correlations(), cot: () => t.cot(), taux: () => t.rates(), courbe: () => t.curve(), surface: (q) => t.surface(q("coin")), ordres: (q) => t.deals(q("market")),
  } : {};
  const server = createServer((req, res) => {
    const send = (status: number, type: string, body: string | Buffer, extra: Record<string, string> = {}) => {
      res.writeHead(status, {
        "content-type": type.includes(";") || typeof body !== "string" ? type : `${type}; charset=utf-8`, "cache-control": "no-store", "x-frame-options": "DENY", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
        "content-security-policy": "default-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'self'; font-src 'self'; img-src data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'", ...extra,
      });
      res.end(body);
    };
    try {
      if (!allowed(req, (server.address() as { port: number }).port)) return send(403, "text/plain", "Refusé");
      const { pathname, searchParams } = new URL(req.url ?? "/", "http://bot");
      // Le lien ouvert par Windows n'a ni « ? » ni « = » : l'explorateur les comprend mal.
      const given = pathname.startsWith("/ouvrir/") ? pathname.slice(8) : pathname === "/" ? searchParams.get("code")?.trim() : undefined;
      if (req.method === "GET" && given && same(given, code)) return send(302, "text/plain", "", { location: "/", "set-cookie": `${COOKIE}=${code}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000` });
      const cookie = (req.headers.cookie ?? "").split(/;\s*/).find((x) => x.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1) ?? "";
      if (!same(cookie, code)) return req.method === "GET" && pathname === "/" ? send(401, "text/html", LOGIN) : send(401, "text/plain", "Code d'accès manquant : recharge la page.");
      const file = pathname === "/" ? "index.html" : pathname.startsWith("/page/") ? pathname.slice(6) : "";
      if (req.method === "GET" && FILES.has(file)) return send(200, TYPES[extname(file)]!, readFileSync(join(PAGE, file)));
      if (req.method === "GET" && pathname === "/report") return send(200, "application/json", JSON.stringify(bot.report));
      if (req.method === "GET" && pathname === "/state") { bot.watched(); return send(200, "application/json", JSON.stringify(bot.view())); }
      if (req.method === "GET" && pathname === "/lent/state") { bot.watched(); return send(200, "application/json", JSON.stringify(bot.slowView())); }
      if (req.method === "GET" && pathname === "/terminal") { bot.watched(); return send(200, "application/json", JSON.stringify(bot.shell())); }
      const market = searchParams.get("market") ?? "", trade = searchParams.get("trade"), frame = searchParams.get("frame") ?? "1h";
      const later = (p: Promise<unknown>) => void p.then((r) => send(200, "application/json", JSON.stringify(r)), (e) => send(400, "text/plain", (e as Error).message));
      if (req.method === "GET" && pathname === "/candles") {
        if (trade) return send(200, "application/json", JSON.stringify(bot.candles(market, trade)));
        return FRAMES.includes(frame) ? later(bot.liveCandles(market, frame as Frame)) : send(400, "text/plain", "Durée inconnue");
      }
      if (req.method === "GET" && pathname === "/news") return later(bot.news(market));
      const view = pathname.startsWith("/t/") ? pathname.slice(3) : "";
      if (req.method === "GET" && Object.hasOwn(views, view)) return later((async () => views[view]!((name) => searchParams.get(name) ?? ""))());
      const name = pathname.slice(1), post = req.method === "POST" && Object.hasOwn(posts, name) ? posts[name] : undefined;
      if (!post) return send(404, "text/plain", "Introuvable");
      Promise.resolve(post()).then(() => send(200, "application/json", "{}"), (e) => send(400, "text/plain", (e as Error).message));
    } catch (e) { log(`Page : ${(e as Error).message}`); if (!res.headersSent) send(500, "text/plain", "Erreur"); }
  });
  server.on("error", (e: NodeJS.ErrnoException) => log(`Page indisponible (${e.code}). Le bot continue sans elle.`));
  server.listen(port, "127.0.0.1", () => {
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    log(`Page du bot : ${url}`);
    console.log(`Code d'accès de la page : ${code}`);
    if (process.env.BOT_OPEN === "1" && process.platform === "win32") execFile("explorer.exe", [`${url}/ouvrir/${code}`], () => {});
  });
  return server;
}
