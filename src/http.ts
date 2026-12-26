/** `label` remplace l'URL dans les erreurs : les URL RPC et Telegram contiennent des secrets. */
export class HttpError extends Error {
  status: number;
  body: string;
  constructor(label: string, status: number, body: string) {
    super(`${label} : HTTP ${status}`);
    this.status = status;
    this.body = body;
  }
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Espace les départs de requêtes d'au moins `gapMs`. */
export class RateLimiter {
  private next = 0;
  private gapMs: number;
  constructor(gapMs: number) { this.gapMs = gapMs; }
  async wait() {
    const now = Date.now();
    const at = Math.max(now, this.next);
    this.next = at + this.gapMs;
    if (at > now) await sleep(at - now);
  }
}

interface FetchOpts { timeoutMs?: number; limiter?: RateLimiter }
export async function fetchJson(label: string, url: string, init: RequestInit = {}, opts: FetchOpts = {}): Promise<unknown> {
  const body = await fetchText(label, url, init, opts);
  try { return JSON.parse(body); } catch { throw new Error(`${label} : réponse illisible`); }
}
export async function fetchText(label: string, url: string, init: RequestInit = {}, opts: FetchOpts = {}): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    await opts.limiter?.wait();
    let res: Response, body: string;
    try {
      res = await fetch(url, { ...init, signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000) });
      body = await res.text();
    } catch (e) {
      const cause = (e as { cause?: { code?: string } }).cause?.code;
      throw new Error(`${label} : injoignable (${cause ?? (e as Error).name})`);
    }
    if ((res.status === 429 || res.status >= 500) && attempt < 2) {
      await sleep(Math.min(Number(res.headers.get("retry-after")) * 1000 || 1000 * 2 ** attempt, 10_000));
      continue;
    }
    if (!res.ok) throw new HttpError(label, res.status, body);
    return body;
  }
}
