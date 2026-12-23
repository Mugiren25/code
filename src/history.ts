/** Garde chaque CA vérifiée, une ligne par token, la plus récente en premier. */
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { z } from "zod";
import type { Report } from "./scan.ts";

const Check = z.object({
  mint: z.string(), name: z.string(), symbol: z.string(), title: z.string(), verified: z.boolean(), danger: z.number(), risk: z.number(),
  firstAt: z.number(), at: z.number(), count: z.number(), firstMcap: z.number().nullable(), mcap: z.number().nullable(),
});
export type Check = z.infer<typeof Check>;
const KEEP = 200;

export class History {
  private path: string;
  private log: (t: string) => void;
  list: Check[] = [];
  constructor(path: string, log: (t: string) => void) {
    this.path = path; this.log = log;
    if (!existsSync(path)) return;
    try { this.list = z.array(Check).parse(JSON.parse(readFileSync(path, "utf8"))); }
    catch { // fichier abîmé : mis de côté, jamais écrasé
      try { renameSync(path, `${path}.abime-${Date.now()}`); } catch { /* il sera remplacé */ }
      log("Historique des CA illisible : il a été mis de côté, un nouveau commence.");
    }
  }
  add(r: Report, at = Date.now()) {
    const old = this.list.find((c) => c.mint === r.mint);
    const { mint, name, symbol, title, verified, danger, mcap } = r;
    this.list = [
      { mint, name, symbol, title, verified, danger, risk: r.risk.level, mcap, at, firstAt: old?.firstAt ?? at, firstMcap: old ? old.firstMcap : mcap, count: (old?.count ?? 0) + 1 },
      ...this.list.filter((c) => c !== old),
    ].slice(0, KEEP);
    try { writeFileSync(`${this.path}.tmp`, JSON.stringify(this.list)); renameSync(`${this.path}.tmp`, this.path); }
    catch (e) { this.log(`Historique des CA non enregistré : ${(e as Error).message}`); }
  }
}
