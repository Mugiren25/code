/** Garde un compte sur le disque : fichier toujours complet, et une copie par heure sur 3 heures. */
import { copyFileSync, existsSync, readFileSync, renameSync, statSync } from "node:fs";
import { writeSafe } from "../store.ts";
import { HOUR } from "./data.ts";
import { errText } from "./text.ts";

export class Keep<T> {
  private path: string;
  private valid: (x: T) => boolean;
  private now: () => number;
  private log: (t: string) => void;
  private saved = "";

  constructor(path: string, valid: (x: T) => boolean, now: () => number, log: (t: string) => void) {
    this.path = path; this.valid = valid; this.now = now; this.log = log;
  }
  private get backups() { return [1, 2, 3].map((n) => `${this.path}.sauvegarde${n}`); }
  private read(path: string): T {
    const x = JSON.parse(readFileSync(path, "utf8")) as T;
    if (!this.valid(x)) throw new Error("format inattendu");
    return x;
  }
  /** null = rien d'enregistré. `old` = fichier abîmé, une sauvegarde est reprise : les derniers trades peuvent manquer. */
  load(): { state: T; old: boolean } | null {
    const { path } = this;
    if (![path, ...this.backups].some((f) => existsSync(f))) return null;
    try { if (existsSync(path)) return { state: this.read(path), old: false }; } catch (e) { this.log(`${path} est illisible : ${errText(e)}`); }
    for (const f of this.backups) {
      let state: T;
      try { state = this.read(f); } catch { continue; }
      if (existsSync(path)) renameSync(path, `${path}.abime`);
      return { state, old: true };
    }
    throw new Error(`${path} et ses sauvegardes sont illisibles. Renomme-les pour repartir de zéro.`);
  }
  save(state: T) {
    const { path } = this, [a, b, c] = this.backups as [string, string, string], text = JSON.stringify(state);
    if (text === this.saved && existsSync(a)) return;
    // Le fichier en place est toujours complet : on en garde une copie par heure, sur 3 heures.
    if (existsSync(path) && (!existsSync(a) || this.now() - statSync(a).mtimeMs > HOUR)) {
      try { if (existsSync(b)) copyFileSync(b, c); if (existsSync(a)) copyFileSync(a, b); copyFileSync(path, a); } catch (e) { this.log(`Sauvegarde impossible : ${errText(e)}`); }
    }
    writeSafe(path, text); this.saved = text;
  }
}
