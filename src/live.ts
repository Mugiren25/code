const TOKENS = ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"];
/** Programmes qui déplacent de l'argent ou des tokens sans pouvoir faire d'échange. */
const PLAIN = new Set([
  "11111111111111111111111111111111", "ComputeBudget111111111111111111111111111111", "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr", "Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo",
  ...TOKENS, "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
]);
/** Vrai si la transaction ne peut pas être un trade : échec, simple envoi, ou aucun token déplacé. Les wallets connus en reçoivent des milliers par jour. */
export function isSpam(err: unknown, logs: string[]): boolean {
  if (err) return true;
  if (!logs.length || logs.some((l) => l.startsWith("Log truncated"))) return false; // dans le doute, on lit
  const programs = logs.flatMap((l) => /^Program (\w+) invoke/.exec(l)?.[1] ?? []);
  return programs.length > 0 && (programs.every((p) => PLAIN.has(p)) || !programs.some((p) => TOKENS.includes(p)));
}

/** Helius compte 2 crédits par 0,1 Mo reçu : avec plus de fausses transactions que ça en une heure, un wallet coûte trop cher en direct. */
const FLOOD_BYTES = 10_000_000, HOUR = 3600_000;
const MUTE_MS = 6 * HOUR;

/** Prévient à chaque transaction utile d'un wallet. Le contenu est ensuite lu par WalletWatcher. */
export class LiveFeed {
  connected = false;
  private url: string;
  private wallets: string[];
  private onActivity: (wallet: string, signature: string, spam: boolean) => void;
  /** Appelée quand la connexion tombe : il faut relire les wallets sans attendre. */
  onDown: () => void = () => {};
  /** Appelée quand un wallet bombardé est coupé du direct pour économiser les crédits. */
  onFlood: (wallet: string) => void = () => {};
  private mutedUntil = new Map<string, number>();
  private spam = new Map<string, { since: number; bytes: number }>();
  private ws: WebSocket | null = null;
  private stopped = false;
  private lastSeen = 0;

  constructor(rpcUrl: string, wallets: string[], onActivity: (wallet: string, signature: string, spam: boolean) => void) {
    this.url = rpcUrl.replace(/^http/, "ws");
    this.wallets = wallets;
    this.onActivity = onActivity;
  }

  muted(wallet: string) { return (this.mutedUntil.get(wallet) ?? 0) > Date.now(); }

  private flooded(wallet: string, bytes: number): boolean {
    const now = Date.now();
    let s = this.spam.get(wallet);
    if (!s || now - s.since > HOUR) this.spam.set(wallet, s = { since: now, bytes: 0 });
    if ((s.bytes += bytes) < FLOOD_BYTES) return false;
    this.spam.delete(wallet);
    this.mutedUntil.set(wallet, now + MUTE_MS);
    return true;
  }

  start() {
    if (this.stopped) return;
    const ws = new WebSocket(this.url), byRequest = new Map<number, string>(), bySub = new Map<number, string>();
    const wallets = this.wallets, cut = new Set(wallets.filter((w) => this.muted(w))), active = wallets.filter((w) => !cut.has(w));
    this.ws = ws;
    this.lastSeen = Date.now();
    // Une connexion morte ne prévient pas toujours : on envoie un ping et on exige des nouvelles.
    const beat = setInterval(() => {
      if (Date.now() - this.lastSeen > 90_000) return end();
      if ([...cut].some((w) => !this.muted(w))) return end(); // coupure finie : on se reconnecte pour le suivre de nouveau
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ jsonrpc: "2.0", id: 0, method: "getHealth" }));
    }, 30_000);
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
      const was = this.connected;
      this.connected = false;
      if (was && !this.stopped) this.onDown();
      clearInterval(beat);
      ws.close();
      if (!this.stopped) setTimeout(() => this.start(), 5000);
    };
    ws.onopen = () => active.forEach((w, i) => {
      byRequest.set(i + 1, w);
      ws.send(JSON.stringify({ jsonrpc: "2.0", id: i + 1, method: "logsSubscribe", params: [{ mentions: [w] }, { commitment: "confirmed" }] }));
    });
    ws.onmessage = (e) => {
      this.lastSeen = Date.now();
      let m: { id?: number; result?: unknown; error?: unknown; method?: string; params?: { subscription?: number; result?: { value?: { signature?: string; err?: unknown; logs?: string[] } } } };
      try { m = JSON.parse(String(e.data)); } catch { return; }
      const asked = m.id === undefined ? undefined : byRequest.get(m.id);
      if (asked && typeof m.result === "number") {
        bySub.set(m.result, asked);
        // Tant que tous les abonnements ne sont pas confirmés, l'interrogation rapide continue.
        this.connected = !ended && wallets === this.wallets && bySub.size === active.length;
      } else if (m.method === "logsNotification") {
        const w = bySub.get(m.params?.subscription ?? -1), v = m.params?.result?.value;
        if (!w || !v?.signature || this.muted(w)) return;
        const spam = isSpam(v.err, v.logs ?? []);
        this.onActivity(w, v.signature, spam);
        if (spam && this.flooded(w, String(e.data).length)) {
          cut.add(w);
          ws.send(JSON.stringify({ jsonrpc: "2.0", id: 0, method: "logsUnsubscribe", params: [m.params!.subscription] }));
          this.onFlood(w);
        }
      }
    };
    ws.onerror = end;
    ws.onclose = end;
  }

  /** Change la liste : la connexion est refaite, et la lecture rapide prend le relais en attendant. */
  watch(wallets: string[]) { this.wallets = wallets; this.connected = false; this.ws?.close(); }

  stop() { this.stopped = true; this.ws?.close(); }
}
