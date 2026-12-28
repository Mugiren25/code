/** Tableau de bord local : http://127.0.0.1, visible seulement depuis cet ordinateur. */
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { join } from "node:path";
import { z } from "zod";
import type { Charts, Mark } from "./charts.ts";
import type { Config } from "./config.ts";
import { gainPct, type Engine } from "./engine.ts";
import type { Flow } from "./flow.ts";
import type { Check } from "./history.ts";
import { notReady } from "./real.ts";
import type { Refused } from "./refused.ts";
import type { Entry } from "./report.ts";
import { isWeak, walletScores } from "./scores.ts";
import type { RealStatus } from "./switch.ts";

export type Action = "pause" | "resume" | "panic" | "follow" | "unfollow";
export interface JournalEntry extends Entry { mint?: string; name?: string; proceedsSol?: number; reason?: string; buyers?: string[]; filters?: string[] }

const mean = (l: number[]) => (l.length ? l.reduce((a, b) => a + b, 0) / l.length : null);
export function stats(pnls: number[]) {
  const wins = pnls.filter((p) => p > 0), losses = pnls.filter((p) => p <= 0);
  return { best: pnls.length ? pnls.reduce((a, b) => Math.max(a, b)) : null, worst: pnls.length ? pnls.reduce((a, b) => Math.min(a, b)) : null, avgWin: mean(wins), avgLoss: mean(losses), avg: mean(pnls) };
}

/** Garde en mémoire ce que la page affiche. */
export class Board {
  private entries: JournalEntry[] = [];
  private feed: { at: number; text: string }[] = [];
  constructor(journalPath: string) {
    if (!existsSync(journalPath)) return;
    for (const line of readFileSync(journalPath, "utf8").split("\n")) {
      try { if (line) this.entries.push(JSON.parse(line)); } catch { /* ligne coupée par un arrêt brutal */ }
    }
  }
  journal(entry: object) { this.entries.push(entry as JournalEntry); }
  log(text: string, at = Date.now()) { this.feed.unshift({ at, text }); this.feed.length = Math.min(this.feed.length, 80); }

  /** Activité des wallets depuis le démarrage du bot. */
  private seen = new Map<string, { at: number; buys: number; sells: number }>();
  trade(t: { wallet: string; side: "buy" | "sell"; at: number }) {
    const w = this.seen.get(t.wallet) ?? { at: 0, buys: 0, sells: 0 };
    w.at = Math.max(w.at, t.at); w[t.side === "buy" ? "buys" : "sells"]++;
    this.seen.set(t.wallet, w);
  }

  /** Tokens à dessiner, le plus important en premier. */
  chartMints(engine: Engine, charts: Charts) {
    return charts.choose(Object.keys(engine.state.positions), this.entries.filter((e) => e.type === "close" && e.mint).slice(-8).reverse().map((e) => e.mint!));
  }
  private botMarks(mint: string): Mark[] {
    return this.entries.filter((e) => e.mint === mint && (e.type === "buy" || e.type === "close" || e.type === "partial"))
      .map((e) => ({ at: e.at ?? 0, side: e.type === "buy" ? "buy" as const : "sell" as const, who: "Bot", bot: true }));
  }

  history(): JournalEntry[] { return this.entries; }
  /** Trades de la simulation, pour noter les wallets aussi en argent réel. */
  past: JournalEntry[] = [];
  scores(wallets: { address: string; label: string }[]) { return walletScores([...this.past, ...this.entries], wallets); }
  weak(wallets: { address: string; label: string }[]) { return new Set([...this.scores(wallets)].flatMap(([a, s]) => (isWeak(s) ? [a] : []))); }
  /** Gain ou perte de chaque trade terminé, en SOL. */
  results() { return this.entries.flatMap((e) => (e.type === "close" && e.pnlSol !== undefined ? [e.pnlSol] : [])); }
  private lastAt(type: string) { return this.entries.findLast((e) => e.type === type)?.at ?? 0; }

  snapshot(engine: Engine, cfg: Config, real: boolean, live: boolean, narrativeOn: boolean, charts?: Charts, wallet?: string, flow?: Flow, checks: Check[] = [], setup?: RealStatus, refused?: Refused) {
    const scores = this.scores(cfg.wallets);
    const s = engine.state, now = Date.now(), since = now - cfg.entry.windowMinutes * 60_000;
    const label = new Map(cfg.wallets.map((w) => [w.address, w.label]));
    const names = (list: string[]) => list.map((w) => label.get(w) ?? w.slice(0, 4));
    const closes = this.entries.filter((e) => e.type === "close" && e.pnlSol !== undefined);
    let total = 0;
    const curve = closes.map((e) => ({ at: e.at ?? 0, name: e.name ?? "", pnl: e.pnlSol!, total: (total += e.pnlSol!) }));
    return {
      now, real, wallet, missing: real ? [] : notReady(this.entries), live, paused: s.paused, halted: s.day.halted,
      equity: engine.equity(), cash: s.cashSol, startingSol: s.startingSol, today: engine.equity() - s.day.startEquity,
      wallets: cfg.wallets.length, minWallets: cfg.entry.minWallets, windowMinutes: cfg.entry.windowMinutes, maxPositions: cfg.entry.maxPositions,
      rules: {
        ...engine.settings(), positionSol: cfg.entry.positionSol, stopLossPct: cfg.exit.stopLossPct, takeProfits: cfg.exit.takeProfits, maxHoldMinutes: cfg.exit.maxHoldMinutes, safety: cfg.safety, questions: cfg.questions,
        maxDailyLossSol: cfg.risk.maxDailyLossSol, narrativeOn, narratives: s.day.narratives, narrativeMax: cfg.narrative.maxPerDay,
      },
      walletList: cfg.wallets.map((w) => ({ address: w.address, label: w.label, ...(this.seen.get(w.address) ?? { at: 0, buys: 0, sells: 0 }), score: scores.get(w.address) ?? null })),
      stats: stats(closes.map((e) => e.pnlSol!)),
      lastBuyAt: this.lastAt("buy"), lastExitAt: Math.max(this.lastAt("close"), this.lastAt("partial")), lastRejectAt: this.lastAt("reject"),
      positions: Object.values(s.positions).map((p) => ({
        mint: p.mint, name: p.symbol, openedAt: p.openedAt, cost: p.costSol, pnl: p.realizedSol + p.valueSol - p.costSol, gain: gainPct(p),
        buyers: names(p.buyers), stuck: p.noRouteSince !== null,
      })),
      watching: Object.entries(s.signals).filter(([m]) => !s.positions[m])
        .map(([mint, list]) => { const l = list.filter((x) => x.at >= since); return { mint, buyers: names(l.map((x) => x.wallet)), at: Math.max(0, ...l.map((x) => x.at)) }; })
        .filter((w) => w.buyers.length).sort((a, b) => b.buyers.length - a.buyers.length || b.at - a.at).slice(0, 8),
      closed: closes.length, won: closes.filter((e) => e.pnlSol! > 0).length, curve: curve.slice(-500),
      trades: closes.slice(-50).reverse().map((e) => ({ at: e.at, mint: e.mint, name: e.name, cost: e.costSol, pnl: e.pnlSol, why: e.why })),
      rejected: this.entries.reduce((n, e) => n + (e.type === "reject" ? 1 : 0), 0),
      rejects: this.entries.filter((e) => e.type === "reject").slice(-12).reverse().map((e) => ({ at: e.at, mint: e.mint, name: e.name, why: e.why, after: refused?.of(e.mint) ?? null })),
      refused: refused?.view() ?? null,
      feed: this.feed.slice(0, 30), flow: flow?.view() ?? null, checks, setup: setup ?? null,
      charts: charts?.view(this.chartMints(engine, charts), (m) => this.botMarks(m), now) ?? [],
    };
  }
}

/** Demandes du panneau « Argent du bot ». */
export function setFunds(engine: Engine, body: string) {
  const n = z.coerce.number(), q = z.union([z.strictObject({ add: n }), z.strictObject({ auto: z.literal(true) }), z.strictObject({ stake: n, dailyLoss: n, stopLossPct: n, takeProfits: z.array(n), protectAfterPct: n })]).safeParse(JSON.parse(body));
  if (!q.success) throw new Error("Entre un nombre, par exemple 1 ou 0.5.");
  if ("add" in q.data) engine.addFunds(q.data.add); else if ("auto" in q.data) engine.setAuto(); else engine.setMoney(q.data);
  return {};
}

/** Refuse les requêtes d'un site web qui essaierait de piloter le bot depuis le navigateur. */
export function allowed(req: Pick<IncomingMessage, "headers" | "method">, port: number): boolean {
  const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  if (!hosts.includes(req.headers.host ?? "")) return false;
  if (req.method === "GET") return true;
  return req.headers["x-bot"] === "1" && hosts.some((h) => req.headers.origin === `http://${h}`);
}

const ACTIONS = new Set(["pause", "resume", "panic", "follow", "unfollow"]);
export const PAGE = join(import.meta.dirname, "dashboard.html");

async function readText(req: IncomingMessage, max = 200_000) {
  let text = "";
  for await (const part of req) { text += part; if (text.length > max) throw new Error("Texte trop long."); }
  return text;
}

export function serve(port: number, snapshot: (chain: string) => object, act: (a: Action, chain: string) => void, log: (t: string) => void, posts: Record<string, (text: string, chain: string) => Promise<object>> = {}): Server {
  const server = createServer((req, res) => {
    const send = (code: number, type: string, body: string) => {
      res.writeHead(code, {
        "content-type": `${type}; charset=utf-8`, "cache-control": "no-store", "x-frame-options": "DENY", "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
      });
      res.end(body);
    };
    try {
      if (!allowed(req, (server.address() as { port: number }).port)) return send(403, "text/plain", "Refusé");
      const { pathname, searchParams } = new URL(req.url ?? "/", "http://bot"), chain = searchParams.get("chain") ?? "solana";
      if (req.method === "GET" && pathname === "/") return send(200, "text/html", readFileSync(PAGE, "utf8"));
      if (req.method === "GET" && pathname === "/state") return send(200, "application/json", JSON.stringify(snapshot(chain)));
      const action = pathname.slice(1);
      if (req.method === "POST" && ACTIONS.has(action)) { act(action as Action, chain); return send(200, "application/json", "{}"); }
      const post = req.method === "POST" && Object.hasOwn(posts, action) ? posts[action] : undefined;
      if (post) {
        return void readText(req).then((text) => post(text, chain)).then((r) => send(200, "application/json", JSON.stringify(r)), (e) => send(400, "text/plain", (e as Error).message));
      }
      send(404, "text/plain", "Introuvable");
    } catch (e) { log(`Tableau de bord : ${(e as Error).message}`); if (!res.headersSent) send(500, "text/plain", "Erreur"); }
  });
  // Sans tableau de bord, le bot continue de fonctionner.
  server.on("error", (e: NodeJS.ErrnoException) => log(`Tableau de bord indisponible (${e.code}). Le bot continue sans lui.`));
  server.listen(port, "127.0.0.1", () => {
    const url = `http://127.0.0.1:${port}`;
    log(`Tableau de bord : ${url}`);
    if (process.env.BOT_OPEN === "1" && process.platform === "win32") execFile("explorer.exe", [url], () => {});
  });
  return server;
}
