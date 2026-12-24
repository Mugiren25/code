/** Activation de l'argent réel depuis la page locale. La clé n'est jamais renvoyée, ni écrite dans un journal. */
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { checkWallet, isAuto, LimitsSchema, loadReal, notReady, REAL_DIR, saveReal, stopAuto, type Limits } from "./real.ts";
import type { Entry } from "./report.ts";
import type { Rpc } from "./solana.ts";
import { Store } from "./store.ts";

const Form = z.object({
  secret: z.string().min(1),
  positionSol: z.number().min(0.01).max(0.2), maxPositions: z.number().int().min(1).max(5), maxDailyLossSol: z.number().min(0.01).max(0.5),
  confirm: z.string(), anyway: z.string(), auto: z.boolean().default(false),
});
export interface RealStatus { active: boolean; address: string | null; limits: Limits; problem: string | null;
  /** Passage automatique demandé, et ce qui l'empêche en dehors de la simulation. */
  auto: boolean; autoProblem: string | null;
  /** Moment prévu du passage, ou null. */
  switchAt: number | null }

/** Temps laissé pour annuler avant le passage automatique. */
export const NOTICE_MS = 120_000

export class RealSetup {
  status: RealStatus = { active: false, address: null, limits: LimitsSchema.parse({}), problem: null, auto: false, autoProblem: null, switchAt: null };
  private d: { rpc: Pick<Rpc, "call">; readonly tracked: string[]; entries: () => Entry[]; dir?: string };
  constructor(d: RealSetup["d"]) { this.d = d; this.refresh(); }
  private get dir() { return this.d.dir ?? REAL_DIR; }

  private refresh() {
    const off = { active: false, address: null, limits: LimitsSchema.parse({}), problem: null, auto: false, autoProblem: null, switchAt: null };
    if (!existsSync(join(this.dir, "wallet.key"))) { this.status = off; return; }
    try { const r = loadReal(this.dir); this.status = { active: true, address: r.wallet.address, limits: r.limits, problem: null, auto: isAuto(this.dir), autoProblem: null, switchAt: null }; }
    catch { this.status = { ...off, problem: "Les réglages du mode réel sont illisibles. Efface la clé puis recommence." }; }
  }
  /** Refuse si le bot réel tourne déjà. */
  private locked<T>(run: () => T): T {
    const unlock = new Store(this.dir).lock();
    try { return run(); } finally { unlock(); }
  }

  /** Montre à qui appartient la clé, sans rien enregistrer. */
  async look(secret: string) { return checkWallet(secret, this.d.tracked, this.d.rpc); }

  async activate(body: string): Promise<RealStatus> {
    let raw: unknown;
    try { raw = JSON.parse(body); } catch { throw new Error("Formulaire illisible. Recharge la page."); }
    const form = Form.safeParse(raw);
    if (!form.success) throw new Error("Réglages refusés : mise de 0,01 à 0,2 SOL, 1 à 5 positions, perte du jour de 0,01 à 0,5 SOL.");
    const f = form.data;
    if (this.status.active) throw new Error("Le mode réel est déjà activé. Efface d'abord la clé pour en changer.");
    if (!f.auto && notReady(this.d.entries()).length && f.anyway.trim() !== "JE CONTINUE QUAND MEME") throw new Error("La simulation n'est pas encore bonne. Tape JE CONTINUE QUAND MEME pour passer outre.");
    if (f.confirm.trim() !== "ARGENT REEL") throw new Error("Tape ARGENT REEL pour confirmer.");
    const { balance } = await this.look(f.secret);
    const limits = LimitsSchema.parse({ positionSol: f.positionSol, maxPositions: f.maxPositions, maxDailyLossSol: f.maxDailyLossSol });
    // En automatique, l'argent peut arriver plus tard : le solde est contrôlé au moment du passage.
    if (!f.auto && balance < limits.positionSol + limits.reserveSol) throw new Error(`Ce wallet contient ${balance.toFixed(4)} SOL. Il faut au moins ${(limits.positionSol + limits.reserveSol).toFixed(2)} SOL pour un achat et ses frais.`);
    this.locked(() => saveReal(f.secret, limits, this.dir, f.auto));
    this.refresh();
    return this.status;
  }

  /** Ce qui interdit encore de démarrer. Avec le passage automatique, la simulation doit d'abord être bonne. */
  blockers(): string[] { return this.status.auto ? notReady(this.d.entries()) : []; }

  /** Annule le passage automatique. La clé reste seulement si la simulation est bonne. */
  async stopAuto(): Promise<RealStatus> {
    if (this.blockers().length) return this.remove();
    this.locked(() => stopAuto(this.dir));
    this.refresh();
    return this.status;
  }

  /** À appeler régulièrement. Vrai quand il faut passer en argent réel maintenant. */
  async due(now: number): Promise<boolean> {
    const s = this.status;
    if (!s.active || !s.auto || this.blockers().length) { s.switchAt = null; return false; }
    const { value } = await this.d.rpc.call("getBalance", [s.address]) as { value: number }, balance = value / 1e9, need = s.limits.positionSol + s.limits.reserveSol;
    if (this.status !== s) return false; // annulé pendant la lecture du solde
    s.autoProblem = balance < need ? `La simulation est bonne, mais le wallet du bot contient ${balance.toFixed(4)} SOL. Envoie au moins ${need.toFixed(2)} SOL pour que le passage se fasse.`
      : balance > s.limits.maxWalletSol ? `La simulation est bonne, mais le wallet du bot contient plus de ${s.limits.maxWalletSol} SOL. Retire l'excédent pour que le passage se fasse.` : null;
    if (s.autoProblem) { s.switchAt = null; return false; }
    s.switchAt ??= now + NOTICE_MS;
    return now >= s.switchAt;
  }

  async remove(): Promise<RealStatus> {
    this.locked(() => { rmSync(join(this.dir, "wallet.key"), { force: true }); stopAuto(this.dir); });
    this.refresh();
    return this.status;
  }
}
