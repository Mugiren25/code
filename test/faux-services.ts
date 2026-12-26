/**
 * Chargé avant chaque programme pendant l'essai Windows du bot memecoin (NODE_OPTIONS, voir windows-memecoin.ps1).
 * Garde-fou : le mode réel et son activation s'arrêtent ici, avant que Node ait lu une seule ligne du bot.
 * Les services reçoivent de fausses réponses : l'essai ne dépend d'aucun site et n'envoie rien.
 */
import { appendFileSync, readFileSync } from "node:fs";
import { relative } from "node:path";

const { ESSAI_JOURNAL: journal, ESSAI_SORTIES: exits } = process.env;
const [, file = "", ...args] = process.argv;
const launch = [relative(process.cwd(), file).replaceAll("\\", "/"), ...args].join(" "), dry = args.includes("--verifier");
if (journal && /(^|\/)src\/[\w-]+\.ts( |$)/.test(launch)) {
  appendFileSync(journal, `${launch}\n`);
  // « 42,43,0 » : codes rendus par les lancements suivants, pour essayer le lanceur sans démarrer le bot.
  const turn = readFileSync(journal, "utf8").split("\n").filter((l) => l && !l.includes("--verifier")).length - 1, code = exits?.split(",")[turn];
  if (!dry && code) process.exit(Number(code));
}
if (!dry && (/setup-real\.ts/.test(launch) || (/index\.ts/.test(launch) && args.includes("--real")))) process.exit(0);

const MINT = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263"; // le token testé par check.ts
const RPC: Record<string, unknown> = {
  getAccountInfo: { value: { data: { parsed: { type: "mint", info: { mintAuthority: null, freezeAuthority: null, supply: "1000" } } } } },
  getTokenLargestAccounts: { value: [{ address: "compte", amount: "10" }] },
  getMultipleAccounts: { value: [{ data: { parsed: { info: { owner: "quelqu'un" } } } }] },
  getSignaturesForAddress: [],
};
globalThis.fetch = async (input, init) => {
  const { hostname } = new URL(input instanceof Request ? input.url : input);
  if (hostname === "rpc.invalid") return Response.json({ result: RPC[JSON.parse(String(init?.body)).method] });
  if (hostname === "api.dexscreener.com") return Response.json([{ pairAddress: "pool", baseToken: { address: MINT, name: "Essai", symbol: "ESSAI" }, liquidity: { usd: 1e6 } }]);
  if (hostname === "lite-api.jup.ag") return Response.json({ outAmount: "100000000" });
  throw new TypeError(`${hostname} n'existe pas dans cet essai`);
};
