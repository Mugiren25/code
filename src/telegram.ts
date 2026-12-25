import { randomInt } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { fetchJson, HttpError, sleep } from "./http.ts";
import { findEvmCa } from "./evmscan.ts";
import { findCa } from "./scan.ts";

const Updates = z.object({ result: z.array(z.object({
  update_id: z.number(),
  message: z.object({ date: z.number(), text: z.string().optional(), chat: z.object({ id: z.number() }), from: z.object({ id: z.number() }).optional() }).optional(),
})) });
export type Command = "pause" | "resume" | "panic" | "status";

type Message = { date: number; text?: string | undefined; chat: { id: number } };
/** N'accepte que le chat configuré, et ignore les messages envoyés avant le démarrage. */
const accepted = (msg: Message, chatId: string, startedAt: number) => String(msg.chat.id) === chatId && msg.date * 1000 >= startedAt;
export function parseCommand(msg: Message, chatId: string, startedAt: number): Command | null {
  if (!accepted(msg, chatId, startedAt)) return null;
  const m = /^\/(pause|resume|panic|status)(?:@\w+)?\s*$/.exec(msg.text ?? "");
  return (m?.[1] as Command | undefined) ?? null;
}

/** Adresse de token envoyée dans le chat. */
export function parseCa(msg: Message, chatId: string, startedAt: number): string | null {
  return accepted(msg, chatId, startedAt) && !msg.text?.startsWith("/") ? findCa(msg.text ?? "") ?? findEvmCa(msg.text ?? "") : null;
}

/** Boutons affichés sous la zone de texte du téléphone. */
const BUTTONS: Record<string, Command | "ask-panic"> = { "📊 Statut": "status", "⏸ Pause": "pause", "▶️ Reprendre": "resume", "🛑 Tout vendre": "ask-panic" };
const KEYBOARD = { keyboard: [["📊 Statut"], ["⏸ Pause", "▶️ Reprendre"], ["🛑 Tout vendre"]], resize_keyboard: true, is_persistent: true };
const MENU = [
  { command: "status", description: "Solde et positions" }, { command: "pause", description: "Arrêter les achats sur Solana" }, { command: "resume", description: "Reprendre les achats sur Solana" },
  { command: "panic", description: "Tout vendre et mettre en pause, sur tous les réseaux" }, { command: "annuler", description: "Annuler le passage automatique en argent réel" },
];
const WELCOME = "C'est relié ✅\n\nTu recevras un message à chaque achat et chaque vente. Les boutons en bas pilotent le bot. Envoie une CA pour la vérifier.\n\nTon ordinateur doit rester allumé avec le bot ouvert.";

const Saved = z.object({ token: z.string(), chatId: z.string(), bot: z.string() });
const Me = z.object({ result: z.object({ username: z.string() }) });
const WAIT_MS = 15 * 60_000;
export interface PhoneStatus { state: "off" | "waiting" | "on"; bot: string | null; code: string | null; problem: string | null }
export interface PhoneHandlers { command: (c: Command) => Promise<void>; ca: (ca: string) => Promise<string>; cancelReal: () => Promise<string>; stopped: () => boolean }

/** Lien avec le téléphone, réglé depuis la page. Le token reste dans un fichier de cet ordinateur et n'est jamais renvoyé. */
export class Phone {
  private path: string;
  private log: (t: string) => void;
  private api: string;
  private token: string | null = null;
  private chatId: string | null = null;
  private bot: string | null = null;
  private code: string | null = null;
  private until = 0;
  private problem: string | null = null;

  constructor(path: string, env: { token: string; chatId: string } | undefined, log: (t: string) => void, api = "https://api.telegram.org") {
    this.path = path; this.log = log; this.api = api;
    if (env) { this.token = env.token; this.chatId = env.chatId; }
    if (!existsSync(path)) return;
    try { Object.assign(this, Saved.parse(JSON.parse(readFileSync(path, "utf8")))); }
    catch { this.problem = "Les réglages Telegram sont illisibles. Relie ton téléphone à nouveau."; }
  }

  get status(): PhoneStatus {
    if (this.code && Date.now() > this.until) { this.clear(); this.problem = "Le code a expiré. Recommence."; }
    return { state: this.chatId ? "on" : this.code ? "waiting" : "off", bot: this.bot, code: this.code, problem: this.problem };
  }
  private clear() { this.token = this.chatId = this.bot = this.code = this.problem = null; }

  private call(method: string, body: object, timeoutMs = 10_000, token = this.token) {
    return fetchJson(`Telegram ${method}`, `${this.api}/bot${token}/${method}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }, { timeoutMs });
  }

  /** Étape 1 : vérifie le token, puis attend que le bon téléphone envoie le code. */
  async connect(text: string): Promise<PhoneStatus> {
    const token = /\d{6,}:[\w-]{30,}/.exec(text)?.[0];
    if (!token) throw new Error("Ce n'est pas un token Telegram. Il ressemble à 123456789:AAE… et BotFather te le donne en entier.");
    if (this.chatId) throw new Error("Un téléphone est déjà relié. Enlève-le d'abord.");
    let bot: string;
    try { bot = Me.parse(await this.call("getMe", {}, 10_000, token)).result.username; }
    catch (e) { throw new Error(e instanceof HttpError && [401, 404].includes(e.status) ? "Telegram refuse ce token. Recopie-le en entier depuis BotFather." : "Telegram ne répond pas. Vérifie ta connexion et réessaie."); }
    this.clear();
    this.token = token; this.bot = bot; this.until = Date.now() + WAIT_MS;
    this.code = String(randomInt(100_000, 1_000_000));
    return this.status;
  }
  async disconnect(): Promise<PhoneStatus> {
    this.clear();
    rmSync(this.path, { force: true });
    this.log("Téléphone enlevé");
    return this.status;
  }

  /** Faux si le message n'est pas parti alors qu'un téléphone est relié. */
  async send(text: string, keyboard = false): Promise<boolean> {
    if (!this.chatId) return true;
    try { await this.call("sendMessage", { chat_id: this.chatId, text: text.slice(0, 4000), link_preview_options: { is_disabled: true }, ...(keyboard ? { reply_markup: KEYBOARD } : {}) }); return true; }
    catch (e) { console.warn((e as Error).message); return false; }
  }

  private async pair(chatId: number) {
    this.chatId = String(chatId); this.code = null;
    writeFileSync(`${this.path}.tmp`, JSON.stringify({ token: this.token, chatId: this.chatId, bot: this.bot }), { mode: 0o600 });
    renameSync(`${this.path}.tmp`, this.path);
    this.log("Téléphone relié avec Telegram");
    await this.call("setMyCommands", { commands: MENU }).catch(() => {});
    await this.send(WELCOME, true);
  }

  private async handle(m: Message, since: number, h: PhoneHandlers): Promise<unknown> {
    const text = m.text?.trim() ?? "";
    if (!this.chatId) {
      // Seul celui qui voit la page connaît le code. Pas de groupe : tout le monde y piloterait le bot.
      if (this.status.state === "waiting" && m.chat.id > 0 && text.replace(/^\/start\s+/, "") === this.code) await this.pair(m.chat.id);
      return;
    }
    if (!accepted(m, this.chatId, since)) return;
    const button = BUTTONS[text], c = button ?? parseCommand(m, this.chatId, since);
    if (c === "ask-panic") return this.send("Ça vend toutes les positions et met en pause, sur tous les réseaux. Pour confirmer, envoie /panic");
    if (c) return h.command(c);
    if (/^\/annuler\b/.test(text)) return this.send(await h.cancelReal().catch((e) => (e as Error).message));
    if (/^\/start\b/.test(text)) return this.send(WELCOME, true);
    const ca = parseCa(m, this.chatId, since);
    if (ca) { await this.send("Je vérifie, environ 10 secondes…"); return this.send(await h.ca(ca).catch((e) => (e as Error).message)); }
    return this.send("Je n'ai pas compris. Utilise les boutons, ou envoie une CA à vérifier.", true);
  }

  /** Tourne tant que le bot est ouvert, relié ou non. */
  async run(h: PhoneHandlers) {
    let token: string | null = null, offset = 0, since = 0;
    while (!h.stopped()) {
      if (!this.token || (!this.chatId && this.status.state !== "waiting")) { token = null; await sleep(1000); continue; }
      if (token !== this.token) { token = this.token; offset = 0; since = Date.now() - 5000; }
      try {
        const { result } = Updates.parse(await this.call("getUpdates", { offset, timeout: this.chatId ? 25 : 5, allowed_updates: ["message"] }, 35_000));
        if (token !== this.token) continue; // changé pendant l'attente
        this.problem = null;
        for (const u of result) {
          offset = u.update_id + 1;
          if (u.message) void this.handle(u.message, since, h).catch((e) => console.error(`Telegram : ${(e as Error).message}`));
        }
      } catch (e) {
        if (token !== this.token) continue;
        const status = e instanceof HttpError ? e.status : 0;
        this.problem = status === 401 ? "Telegram refuse le token : il a été changé. Enlève le téléphone et recommence." : status === 409 ? "Ce bot Telegram est déjà utilisé par un autre programme." : "Telegram ne répond pas, je réessaie.";
        console.warn((e as Error).message); await sleep(5000);
      }
    }
  }
}
