/** Page locale du bot de trading, visible seulement depuis cet ordinateur. */
import { execFile } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { allowed } from "../web.ts";
import type { Frame, TradingBot } from "./bot.ts";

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
const FRAMES = ["1m", "5m", "15m", "1h", "4h", "1j"];
const COOKIE = "bot_trading";
const LOGIN = `<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Bot de trading</title><style>body{background:#070a08;color:#e9f2ea;font:16px/1.5 system-ui;max-width:420px;margin:15vh auto;padding:20px}input,button{font:inherit;padding:9px 12px;border-radius:8px;border:1px solid #35463a;background:#0d120e;color:inherit}input{width:100%;margin:8px 0}</style><h1>Bot de trading</h1><form><label>Code d'accès, écrit dans la fenêtre noire du bot<input name="code" autocomplete="off" autofocus></label><button>Ouvrir</button></form></html>`;

export function serveTrading(port: number, bot: TradingBot, log: (t: string) => void, code: string): Server {
  const posts: Record<string, () => unknown> = { pause: () => bot.setPaused(true), resume: () => bot.setPaused(false), closeall: () => bot.closeAll(), learn: () => bot.learn(), backtest: () => bot.backtest() };
  const server = createServer((req, res) => {
    const send = (status: number, type: string, body: string, extra: Record<string, string> = {}) => {
      res.writeHead(status, {
        "content-type": `${type}; charset=utf-8`, "cache-control": "no-store", "x-frame-options": "DENY", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
        "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; form-action 'self'", ...extra,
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
      if (req.method === "GET" && pathname === "/") return send(200, "text/html", readFileSync(join(import.meta.dirname, "page.html"), "utf8"));
      if (req.method === "GET" && pathname === "/report") return send(200, "application/json", JSON.stringify(bot.report));
      if (req.method === "GET" && pathname === "/state") { bot.watched(); return send(200, "application/json", JSON.stringify(bot.view())); }
      const market = searchParams.get("market") ?? "", trade = searchParams.get("trade"), frame = searchParams.get("frame") ?? "1h";
      const later = (p: Promise<unknown>) => void p.then((r) => send(200, "application/json", JSON.stringify(r)), (e) => send(400, "text/plain", (e as Error).message));
      if (req.method === "GET" && pathname === "/candles") {
        if (trade) return send(200, "application/json", JSON.stringify(bot.candles(market, trade)));
        return FRAMES.includes(frame) ? later(bot.liveCandles(market, frame as Frame)) : send(400, "text/plain", "Durée inconnue");
      }
      if (req.method === "GET" && pathname === "/news") return later(bot.news(market));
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
