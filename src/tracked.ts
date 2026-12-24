/** Wallets Solana suivis, modifiables depuis la page pendant que le bot tourne. */
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { z } from "zod";
import type { Config } from "./config.ts";
import type { Rpc } from "./solana.ts";
import { base58Decode } from "./wallet.ts";

export type Tracked = Config["wallets"][number];
/** Au-delà, une clé RPC gratuite ne suffit plus pour les lire assez souvent. */
export const MAX_SOLANA_WALLETS = 60;

const isAddress = (a: string) => { try { return base58Decode(a).length === 32; } catch { return false; } };

/** Une adresse par ligne, avec un nom si on veut, ou l'export JSON d'Axiom. */
export function parseSolana(text: string): Tracked[] {
  const t = text.trim();
  let rows: [string, string][];
  if (t.startsWith("[")) {
    let raw: unknown;
    try { raw = JSON.parse(t); } catch { throw new Error("Ce texte ressemble à un export, mais il est coupé ou abîmé. Recopie-le en entier."); }
    const list = z.array(z.record(z.string(), z.unknown())).safeParse(raw);
    if (!list.success) throw new Error("Je ne reconnais pas cet export. Colle plutôt une adresse par ligne.");
    rows = list.data.map((r): [string, string] => [String(r.trackedWalletAddress ?? r.address ?? ""), String(r.name ?? r.label ?? "")]).filter(([a]) => !a.startsWith("0x"));
  } else {
    rows = t.split("\n").filter((l) => l.trim()).map((line): [string, string] => {
      if (/0x[0-9a-fA-F]{20}/.test(line)) throw new Error("C'est une adresse Ethereum ou Robinhood. Choisis ce réseau en haut de la page pour l'ajouter.");
      const a = (line.match(/[1-9A-HJ-NP-Za-km-z]{32,}/g) ?? []).sort((x, y) => y.length - x.length)[0];
      // Une clé privée fait 87 ou 88 caractères : on ne la répète surtout pas.
      if (a && a.length > 60) throw new Error("Attention, ça ressemble à une clé privée. Ne la colle jamais ici : il faut l'adresse publique du wallet, environ 44 caractères.");
      if (!a) throw new Error(`Pas d'adresse Solana dans cette ligne : « ${line.trim().slice(0, 40)} »`);
      return [a, line.replace(a, "")];
    });
  }
  const out = new Map<string, Tracked>();
  for (const [address, name] of rows) {
    if (!isAddress(address)) throw new Error(`Adresse invalide : ${address.slice(0, 50)}. Recopie-la en entier.`);
    if (!out.has(address)) out.set(address, { address, label: name.replace(/[\s,;:|"'\t-]+/g, " ").trim().slice(0, 30) || address.slice(0, 6) });
  }
  if (!out.size) throw new Error("Colle au moins une adresse de wallet Solana.");
  return [...out.values()];
}

const Info = z.object({ value: z.array(z.object({ owner: z.string() }).nullable()) });
const Saved = z.object({ minWallets: z.number().int().min(1), wallets: z.array(z.object({ address: z.string().refine(isAddress), label: z.string().min(1) })).min(1) });

export class TrackedList {
  private path: string;
  private cfg: Config;
  /** Appelée après chaque changement. */
  onChange: () => void = () => {};
  /** Le fichier de la page remplace la liste de config.json, pour la simulation comme pour le réel. */
  constructor(cfg: Config, path = "wallets.json") {
    this.cfg = cfg; this.path = path;
    if (!existsSync(path)) return;
    let s: z.infer<typeof Saved>;
    try { s = Saved.parse(JSON.parse(readFileSync(path, "utf8"))); }
    catch { throw new Error(`${path} est illisible. Efface ce fichier pour revenir à la liste de départ.`); }
    cfg.wallets = s.wallets; cfg.entry.minWallets = Math.min(s.minWallets, s.wallets.length);
  }

  private save(wallets: Tracked[], minWallets: number) {
    writeFileSync(`${this.path}.tmp`, JSON.stringify({ minWallets, wallets }, null, 2));
    renameSync(`${this.path}.tmp`, this.path);
    this.cfg.wallets = wallets; this.cfg.entry.minWallets = minWallets;
    this.onChange();
    return { count: wallets.length };
  }

  async add(text: string, rpc: Pick<Rpc, "call">, own?: string) {
    const list = parseSolana(text), fresh = (l: Tracked[]) => { const known = new Set(this.cfg.wallets.map((w) => w.address)); return l.filter((w) => !known.has(w.address)); };
    if (own && list.some((w) => w.address === own)) throw new Error("C'est le wallet du bot : il se copierait lui-même.");
    if (!fresh(list).length) throw new Error("Ces wallets sont déjà dans ta liste.");
    const room = MAX_SOLANA_WALLETS - this.cfg.wallets.length;
    if (fresh(list).length > room) throw new Error(`Tu ajoutes ${fresh(list).length} wallets, mais il reste ${room} place(s) sur ${MAX_SOLANA_WALLETS}. Choisis les meilleurs, ou enlèves-en.`);
    // Une CA collée par erreur ne trade jamais. Si le réseau ne répond pas, on ajoute quand même.
    const info = await rpc.call("getMultipleAccounts", [fresh(list).map((w) => w.address), { encoding: "base64", dataSlice: { offset: 0, length: 0 } }]).then((r) => Info.parse(r).value, () => null);
    const wrong = info && fresh(list).filter((_, i) => info[i] && info[i]!.owner !== "11111111111111111111111111111111");
    if (wrong?.length) throw new Error(`Ce n'est pas un wallet mais un token ou un programme : ${wrong[0]!.address}`);
    const added = fresh(list), used = new Set(this.cfg.wallets.map((w) => w.label)); // relu : la liste a pu changer pendant l'attente
    if (this.cfg.wallets.length + added.length > MAX_SOLANA_WALLETS) throw new Error("La liste vient de changer. Réessaie.");
    const named = added.map((w) => { let label = w.label; for (let i = 2; used.has(label); i++) label = `${w.label} ${i}`; used.add(label); return { ...w, label }; });
    return { ...this.save([...this.cfg.wallets, ...named], this.cfg.entry.minWallets), added: named.length };
  }

  /** `held` : wallets dont dépend un trade ouvert, le bot doit voir leurs ventes. */
  async remove(address: string, held: Set<string>) {
    const w = this.cfg.wallets.find((x) => x.address === address);
    if (!w) throw new Error("Ce wallet n'est plus dans la liste.");
    if (held.has(address)) throw new Error(`Un trade ouvert suit ${w.label}. Enlève-le quand ce trade sera fini.`);
    if (this.cfg.wallets.length - 1 < Math.max(this.cfg.entry.minWallets, 1)) throw new Error(`Il faut garder au moins ${this.cfg.entry.minWallets} wallets.`);
    return this.save(this.cfg.wallets.filter((x) => x !== w), this.cfg.entry.minWallets);
  }

  /** Retire les wallets listés dans un fichier livré avec une mise à jour. Ceux qu'on ne peut pas encore enlever attendent le prochain démarrage. */
  async retire(held: Set<string>, path = "wallets-a-retirer.json"): Promise<string[]> {
    if (!existsSync(path)) return [];
    const gone: string[] = [], later: string[] = [];
    for (const a of z.array(z.string()).catch([]).parse(JSON.parse(readFileSync(path, "utf8")))) {
      const w = this.cfg.wallets.find((x) => x.address === a);
      if (!w) continue;
      try { await this.remove(a, held); gone.push(w.label); } catch { later.push(a); }
    }
    if (later.length) writeFileSync(path, JSON.stringify(later)); else rmSync(path);
    return gone;
  }

  async agree(text: string) {
    const n = Number(text), low = this.cfg.exit.walletsSellingToExit;
    if (!Number.isInteger(n) || n < low || n > this.cfg.wallets.length) throw new Error(`Choisis un nombre entier entre ${low} et ${this.cfg.wallets.length}.`);
    return this.save(this.cfg.wallets, n);
  }
}

/** Secondes entre deux lectures de contrôle d'un wallet : toutes les 5 minutes au plus tard, car un achat plus vieux que 10 minutes ne compte plus. */
export const readEvery = (wallets: number, live: boolean, pollSeconds: number) => (live ? Math.min(300, Math.max(60, wallets * 10)) : Math.max(pollSeconds, wallets / 4));
