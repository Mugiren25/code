/** Démarre le bot de trading en démo : argent fictif, vrais prix. */
import { join } from "node:path";
import { sleep } from "../http.ts";
import { Store } from "../store.ts";
import { Phone } from "../telegram.ts";
import { TradingBot } from "./bot.ts";
import { fetchChart } from "./data.ts";
import { serveTrading } from "./web.ts";

const DIR = join("data", "trading");
const log = (t: string) => console.log(`${new Date().toISOString()} ${t}`);

async function main() {
  const store = new Store(DIR), unlock = store.lock();
  process.on("exit", unlock);
  for (const s of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(s, () => process.exit(0));
  // Envoi seulement : les commandes Telegram restent au bot memecoin.
  const phone = new Phone("telegram.json", undefined, log);
  const bot = new TradingBot({ fetch: fetchChart, path: join(DIR, "state.json"), now: Date.now, log, notify: (t) => void phone.send(`[Trading démo] ${t}`) });
  log("Compte démo : argent fictif, aucun ordre réel.");
  serveTrading(4175, bot, log);
  while (true) {
    try { await bot.start(); break; } catch (e) { log(`${(e as Error).message} Nouvel essai dans 30 secondes.`); await sleep(30_000); }
  }
  while (true) {
    const began = Date.now();
    try { await bot.tick(); } catch (e) { log(`Erreur : ${(e as Error).message}`); }
    await sleep(Math.max(5000, 60_000 - (Date.now() - began)));
  }
}
main().catch((e) => { console.error(`ERREUR : ${(e as Error).message}`); process.exit(1); });
