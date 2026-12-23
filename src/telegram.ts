import { z } from "zod";
import { fetchJson, sleep } from "./http.ts";

const Updates = z.object({ result: z.array(z.object({
  update_id: z.number(),
  message: z.object({ date: z.number(), text: z.string().optional(), chat: z.object({ id: z.number() }), from: z.object({ id: z.number() }).optional() }).optional(),
})) });
export type Command = "pause" | "resume" | "panic" | "status";

/** N'accepte que le chat configuré, et ignore les messages envoyés avant le démarrage. */
export function parseCommand(msg: { date: number; text?: string | undefined; chat: { id: number } }, chatId: string, startedAt: number): Command | null {
  if (String(msg.chat.id) !== chatId || msg.date * 1000 < startedAt) return null;
  const m = /^\/(pause|resume|panic|status)(?:@\w+)?\s*$/.exec(msg.text ?? "");
  return (m?.[1] as Command | undefined) ?? null;
}

export class Telegram {
  private base: string;
  private chatId: string;
  constructor(c: { token: string; chatId: string }) {
    this.base = `https://api.telegram.org/bot${c.token}`;
    this.chatId = c.chatId;
  }
  private call(method: string, body: object, timeoutMs = 10_000) {
    return fetchJson(`Telegram ${method}`, `${this.base}/${method}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }, { timeoutMs });
  }
  async send(text: string) {
    try { await this.call("sendMessage", { chat_id: this.chatId, text: text.slice(0, 4000), link_preview_options: { is_disabled: true } }); }
    catch (e) { console.warn((e as Error).message); }
  }
  async listen(onCommand: (c: Command) => Promise<void>, stopped: () => boolean) {
    const startedAt = Date.now() - 5000;
    let offset = 0;
    while (!stopped()) {
      try {
        const { result } = Updates.parse(await this.call("getUpdates", { offset, timeout: 25, allowed_updates: ["message"] }, 35_000));
        for (const u of result) {
          offset = u.update_id + 1;
          const c = u.message && parseCommand(u.message, this.chatId, startedAt);
          if (c) void onCommand(c).catch((e) => console.error(`Commande ${c} : ${(e as Error).message}`));
        }
      } catch (e) { console.warn((e as Error).message); await sleep(5000); }
    }
  }
}
