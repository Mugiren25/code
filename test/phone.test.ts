import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Phone } from "../src/telegram.ts";

const TOKEN = "123456789:" + "A".repeat(35), CA = "0x" + "c3".repeat(20);
/** Faux serveur Telegram. */
async function fake() {
  const queue: object[] = [], sent: { chat_id: string; text: string }[] = []; let id = 0;
  const server = createServer(async (req, res) => {
    let body = ""; for await (const c of req) body += c;
    const [, bot, method] = req.url!.split("/"), j = JSON.parse(body || "{}");
    if (bot !== `bot${TOKEN}`) { res.statusCode = 401; return res.end("{}"); }
    let result: unknown = true;
    if (method === "getMe") result = { username: "polar_test_bot" };
    if (method === "sendMessage") sent.push(j);
    if (method === "getUpdates") { result = queue.splice(0); if (!(result as []).length) await new Promise((r) => setTimeout(r, 15)); }
    res.end(JSON.stringify({ ok: true, result }));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const say = (text: string, chat = 7, date = Math.floor(Date.now() / 1000)) => queue.push({ update_id: ++id, message: { date, text, chat: { id: chat } } });
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, say, sent, close: () => { server.close(); server.closeAllConnections(); } };
}
const until = async (ok: () => boolean) => { for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 20)); assert.ok(ok(), "rien reçu"); };

test("téléphone : relié seulement avec le code, puis lui seul pilote le bot", async () => {
  const f = await fake(), path = join(mkdtempSync(join(tmpdir(), "tel-")), "telegram.json"), got: string[] = []; let stop = false;
  const h = { command: async (c: string) => { got.push(c); }, ca: async (ca: string) => `verdict ${ca}`, cancelReal: async () => "annulé", stopped: () => stop };
  const p = new Phone(path, undefined, () => {}, f.url), loop = p.run(h);
  await assert.rejects(p.connect("bonjour"), /pas un token/); await assert.rejects(p.connect("999999999:" + "B".repeat(35)), /refuse ce token/);
  const w = await p.connect(`voici ${TOKEN}`);
  assert.deepEqual([w.state, w.bot, /^\d{6}$/.test(w.code!)], ["waiting", "polar_test_bot", true]);
  assert.equal(JSON.stringify(p.status).includes(TOKEN), false);
  f.say("/panic", 666); f.say("000", 666); f.say(w.code!, -100); f.say(`/start ${w.code}`, 7);
  await until(() => f.sent.length > 0);
  assert.deepEqual([p.status.state, p.status.code, f.sent[0]!.chat_id, existsSync(path)], ["on", null, "7", true]);
  f.say("/panic", 666); f.say("/pause", 7, 100); f.say("📊 Statut"); f.say("🛑 Tout vendre"); f.say(CA); f.say("/annuler"); f.say("salut");
  await until(() => f.sent.length >= 6);
  const all = f.sent.map((s) => s.text).join("\n");
  assert.deepEqual(got, ["status"]); assert.match(all, /confirmer, envoie \/panic/); assert.match(all, new RegExp(`verdict ${CA}`)); assert.match(all, /annulé/); assert.match(all, /pas compris/);
  assert.ok(f.sent.every((s) => s.chat_id === "7"));
  f.say("/panic"); await until(() => got.includes("panic"));
  await assert.rejects(p.connect(TOKEN), /déjà relié/);
  assert.equal(new Phone(path, undefined, () => {}, f.url).status.state, "on", "gardé au redémarrage");
  assert.equal((await p.disconnect()).state, "off"); assert.equal(existsSync(path), false);
  stop = true; await loop; f.close();
});
