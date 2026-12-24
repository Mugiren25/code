/** Prévient dès qu'un wallet apparaît dans une transaction. Le contenu est ensuite lu par WalletWatcher. */
export class LiveFeed {
  connected = false;
  private url: string;
  private wallets: string[];
  private onActivity: (wallet: string) => void;
  private ws: WebSocket | null = null;
  private stopped = false;
  private lastSeen = 0;

  constructor(rpcUrl: string, wallets: string[], onActivity: (wallet: string) => void) {
    this.url = rpcUrl.replace(/^http/, "ws");
    this.wallets = wallets;
    this.onActivity = onActivity;
  }

  start() {
    if (this.stopped) return;
    const ws = new WebSocket(this.url), byRequest = new Map<number, string>(), bySub = new Map<number, string>();
    this.ws = ws;
    this.lastSeen = Date.now();
    // Une connexion morte ne prévient pas toujours : on envoie un ping et on exige des nouvelles.
    const beat = setInterval(() => {
      if (Date.now() - this.lastSeen > 90_000) return end();
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ jsonrpc: "2.0", id: 0, method: "getHealth" }));
    }, 30_000);
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
      this.connected = false;
      clearInterval(beat);
      ws.close();
      if (!this.stopped) setTimeout(() => this.start(), 5000);
    };
    const wallets = this.wallets;
    ws.onopen = () => wallets.forEach((w, i) => {
      byRequest.set(i + 1, w);
      ws.send(JSON.stringify({ jsonrpc: "2.0", id: i + 1, method: "logsSubscribe", params: [{ mentions: [w] }, { commitment: "confirmed" }] }));
    });
    ws.onmessage = (e) => {
      this.lastSeen = Date.now();
      let m: { id?: number; result?: unknown; error?: unknown; method?: string; params?: { subscription?: number } };
      try { m = JSON.parse(String(e.data)); } catch { return; }
      const asked = m.id === undefined ? undefined : byRequest.get(m.id);
      if (asked && typeof m.result === "number") {
        bySub.set(m.result, asked);
        // Tant que tous les abonnements ne sont pas confirmés, l'interrogation rapide continue.
        this.connected = !ended && wallets === this.wallets && bySub.size === wallets.length;
      } else if (m.method === "logsNotification") {
        const w = bySub.get(m.params?.subscription ?? -1);
        if (w) this.onActivity(w);
      }
    };
    ws.onerror = end;
    ws.onclose = end;
  }

  /** Change la liste : la connexion est refaite, et la lecture rapide prend le relais en attendant. */
  watch(wallets: string[]) { this.wallets = wallets; this.connected = false; this.ws?.close(); }

  stop() { this.stopped = true; this.ws?.close(); }
}
