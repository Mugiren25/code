/** Démarre le bot de trading en démo : argent fictif, vrais prix. */
import { appendFileSync, existsSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import { sleep } from "../http.ts";
import { Store } from "../store.ts";
import { Phone } from "../telegram.ts";
import { TradingBot } from "./bot.ts";
import { fetchChart, fetchQuotes } from "./data.ts";
import { fetchNews } from "./news.ts";
import { Terminal } from "./terminal.ts";
import { accessCode, markRunning, serveTrading } from "./web.ts";

const DIR = join("data", "trading");
/** Chaque message reste aussi sur le disque, pour comprendre une panne après coup : 2 fichiers de 2 Mo au plus. */
const JOURNAL = join(DIR, "journal.txt");
const log = (t: string) => {
  const line = `${new Date().toISOString()} ${t}`;
  console.log(line);
  try {
    if (existsSync(JOURNAL) && statSync(JOURNAL).size > 2_000_000) renameSync(JOURNAL, join(DIR, "journal-ancien.txt"));
    appendFileSync(JOURNAL, `${line}\n`);
  } catch { /* disque plein ou fichier ouvert ailleurs : la fenêtre suffit */ }
};

async function main() {
  if (existsSync(".env")) process.loadEnvFile(".env");
  const unlock = new Store(DIR).lock(), run = markRunning(join(DIR, "en-marche"));
  process.on("exit", (code) => { unlock(); if (code === 0) run.clean(); });
  for (const s of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(s, () => process.exit(0));
  process.on("uncaughtExceptionMonitor", (e) => log(`Plantage : ${e.stack ?? e}`));
  // Envoi seulement : les commandes Telegram restent au bot memecoin. Les variables d'environnement passent avant le fichier.
  const { TELEGRAM_BOT_TOKEN: token, TELEGRAM_CHAT_ID: chatId } = process.env;
  const phone = token && chatId ? new Phone(join(DIR, "aucun.json"), { token, chatId }, log) : new Phone(process.env.TRADING_PHONE || "telegram.json", undefined, log);
  const notify = (t: string) => { log(`Message : ${t}`); void phone.send(`[Trading démo] ${t}`); };
  const bot = new TradingBot({ fetch: fetchChart, quotes: fetchQuotes, news: fetchNews, path: join(DIR, "state.json"), slow: join(DIR, "lent.json"), now: Date.now, log, notify });
  if (run.crashed) notify("⚠️ Le bot s'était arrêté sans prévenir (ordinateur éteint ou plantage). Il reprend ses trades ouverts et vérifie leurs stops.");
  if (phone.status.state !== "on") log("Téléphone non relié : aucune alerte ne sera envoyée.");
  log("Compte démo : argent fictif, aucun ordre réel.");
  serveTrading(4175, bot, log, accessCode(join(DIR, "code.txt")), new Terminal({ now: Date.now, log, path: join(DIR, "pays.json"), book: bot.book, quotes: bot.prices }));
  while (true) {
    try { await bot.start(); break; } catch (e) { bot.failed(e); log("Nouvel essai dans 30 secondes."); await sleep(30_000); }
  }
  while (true) {
    const began = Date.now();
    await bot.tick();
    void bot.renew();
    await sleep(Math.max(5000, 60_000 - (Date.now() - began)));
  }
}
// « --verifier » : tous les fichiers viennent d'être chargés, rien n'est lancé. S'il en manque un, Node s'est arrêté en erreur avant cette ligne.
if (process.argv.includes("--verifier")) process.exit(0);
main().catch((e) => { console.error(`ERREUR : ${(e as Error).message}`); process.exit(1); });
