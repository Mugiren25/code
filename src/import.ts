/** npm run import -- export-axiom.json SMART,COPY : remplace les wallets de config.json par ceux de ces groupes. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { ConfigSchema } from "./config.ts";

const Export = z.array(z.object({ trackedWalletAddress: z.string(), name: z.string(), groups: z.array(z.string()).default([]) }));

export function pickWallets(raw: unknown, groups: string[]) {
  const seen = new Set<string>();
  return Export.parse(raw)
    .filter((w) => w.groups.some((g) => groups.includes(g)) && !seen.has(w.trackedWalletAddress) && seen.add(w.trackedWalletAddress))
    .map((w) => ({ address: w.trackedWalletAddress, label: w.name.trim() || w.trackedWalletAddress.slice(0, 6) }));
}

if (process.argv[1] === import.meta.filename) {
  const [file, groups] = process.argv.slice(2);
  if (!file || !groups) { console.error("Usage : npm run import -- export-axiom.json SMART,COPY"); process.exit(1); }
  const wallets = pickWallets(JSON.parse(readFileSync(file, "utf8")), groups.split(","));
  const base = JSON.parse(readFileSync(existsSync("config.json") ? "config.json" : "config.example.json", "utf8"));
  const next = { ...base, wallets };
  const ok = ConfigSchema.safeParse(next);
  if (!ok.success) { console.error(z.prettifyError(ok.error)); process.exit(1); }
  writeFileSync("config.json", JSON.stringify(next, null, 2) + "\n");
  console.log(`${wallets.length} wallets dans config.json.${wallets.length > 40 ? " C'est beaucoup : un RPC payant sera sans doute nécessaire." : ""}`);
}
