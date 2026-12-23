import assert from "node:assert/strict";
import { once } from "node:events";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { allowed, serve } from "../src/web.ts";

test("tableau de bord : seule la page locale peut commander le bot", async () => {
  const acts: string[] = [];
  const server = serve(0, () => ({ ok: 1 }), (a) => acts.push(a), () => {});
  await once(server, "listening");
  const { port, address } = server.address() as AddressInfo;
  assert.equal(address, "127.0.0.1");
  const call = (method: string, path: string, headers: Record<string, string>) => new Promise<number>((done) => {
    request({ port, host: "127.0.0.1", method, path, headers }, (r) => { r.resume(); done(r.statusCode!); }).end();
  });
  const host = `127.0.0.1:${port}`, origin = `http://${host}`;
  assert.equal(await call("GET", "/", { host }), 200);
  assert.equal(await call("GET", "/state", { host: "evil.com" }), 403);
  assert.equal(await call("POST", "/panic", { host }), 403);
  assert.equal(await call("POST", "/panic", { host, origin: "http://evil.com", "x-bot": "1" }), 403);
  assert.equal(await call("POST", "/autre", { host, origin, "x-bot": "1" }), 404);
  assert.deepEqual(acts, []);
  assert.equal(await call("POST", "/panic", { host, origin, "x-bot": "1" }), 200);
  assert.deepEqual(acts, ["panic"]);
  assert.equal(allowed({ method: "GET", headers: {} }, port), false);
  server.close(); server.closeAllConnections();
});
