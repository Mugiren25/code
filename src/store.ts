import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { State } from "./types.ts";

export const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function newState(startingSol: number, now: number): State {
  return {
    version: 1, startingSol, cashSol: startingSol, paused: false,
    day: { date: dayOf(now), startEquity: startingSol, halted: false, narratives: 0 },
    cursors: {}, signals: {}, positions: {}, cooldowns: {},
  };
}

export class Store {
  private dir: string;
  constructor(dir = "data") {
    this.dir = dir;
    mkdirSync(dir, { recursive: true });
  }
  private get statePath() { return join(this.dir, "state.json"); }
  get journalPath() { return join(this.dir, "trades.jsonl"); }

  load(): State | null {
    if (!existsSync(this.statePath)) return null;
    try {
      const s = JSON.parse(readFileSync(this.statePath, "utf8")) as State;
      if (s.version !== 1 || typeof s.cashSol !== "number" || !s.positions) throw new Error("format inattendu");
      return s;
    } catch (e) {
      throw new Error(`${this.statePath} est illisible (${(e as Error).message}). Renomme-le pour repartir de zéro.`);
    }
  }

  /** Écrit à côté puis renomme : une coupure ne laisse jamais un fichier à moitié écrit. */
  save(state: State) {
    writeFileSync(this.statePath + ".tmp", JSON.stringify(state, null, 2));
    renameSync(this.statePath + ".tmp", this.statePath);
  }

  journal(entry: object) { appendFileSync(this.journalPath, JSON.stringify(entry) + "\n"); }

  /** Vrai une seule fois après `npm run panic`. */
  takeStopFile(): boolean {
    const p = join(this.dir, "STOP");
    if (!existsSync(p)) return false;
    rmSync(p);
    return true;
  }

  /** Deux bots sur le même dossier s'écraseraient l'un l'autre. */
  lock(): () => void {
    const p = join(this.dir, "bot.lock");
    if (existsSync(p)) {
      const pid = Number(readFileSync(p, "utf8"));
      if (pid && pid !== process.pid && isAlive(pid)) throw new Error(`Le bot tourne déjà (processus ${pid}).`);
      rmSync(p);
    }
    writeFileSync(p, String(process.pid), { flag: "wx" });
    return () => rmSync(p, { force: true });
  }
}

function isAlive(pid: number) {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; }
}
