/** Page locale du bot de trading, visible seulement depuis cet ordinateur. */
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { allowed } from "../web.ts";
import type { TradingBot } from "./bot.ts";

export function serveTrading(port: number, bot: TradingBot, log: (t: string) => void): Server {
  const posts: Record<string, () => unknown> = { pause: () => bot.setPaused(true), resume: () => bot.setPaused(false), closeall: () => bot.closeAll(), learn: () => bot.learn() };
  const server = createServer((req, res) => {
    const send = (code: number, type: string, body: string) => {
      res.writeHead(code, {
        "content-type": `${type}; charset=utf-8`, "cache-control": "no-store", "x-frame-options": "DENY", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
        "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
      });
      res.end(body);
    };
    try {
      if (!allowed(req, (server.address() as { port: number }).port)) return send(403, "text/plain", "Refusé");
      const { pathname, searchParams } = new URL(req.url ?? "/", "http://bot");
      if (req.method === "GET" && pathname === "/") return send(200, "text/html", readFileSync(join(import.meta.dirname, "page.html"), "utf8"));
      if (req.method === "GET" && pathname === "/state") return send(200, "application/json", JSON.stringify(bot.view()));
      if (req.method === "GET" && pathname === "/candles") return send(200, "application/json", JSON.stringify(bot.candles(searchParams.get("market") ?? "", searchParams.get("trade") ?? undefined)));
      const name = pathname.slice(1), post = req.method === "POST" && Object.hasOwn(posts, name) ? posts[name] : undefined;
      if (!post) return send(404, "text/plain", "Introuvable");
      Promise.resolve(post()).then(() => send(200, "application/json", "{}"), (e) => send(400, "text/plain", (e as Error).message));
    } catch (e) { log(`Page : ${(e as Error).message}`); if (!res.headersSent) send(500, "text/plain", "Erreur"); }
  });
  server.on("error", (e: NodeJS.ErrnoException) => log(`Page indisponible (${e.code}). Le bot continue sans elle.`));
  server.listen(port, "127.0.0.1", () => {
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    log(`Page du bot : ${url}`);
    if (process.env.BOT_OPEN === "1" && process.platform === "win32") execFile("explorer.exe", [url], () => {});
  });
  return server;
}
