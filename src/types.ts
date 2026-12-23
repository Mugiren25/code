/** Trade d'un wallet suivi, lu sur la blockchain. */
export interface WalletTrade {
  side: "buy" | "sell";
  wallet: string;
  mint: string;
  signature: string;
  at: number; // ms
  /** Part du solde vendue (0 à 1). 1 pour un achat. */
  fraction: number;
}

export interface Pair {
  address: string;
  name: string;
  symbol: string;
  liquidityUsd: number | null;
  fdvUsd: number | null;
  volume24hUsd: number | null;
  createdAt: number | null;
  /** Variation du prix sur 5 minutes, en %. */
  change5m?: number | null;
  links: string[];
}

export interface NarrativeResult { score: number; theme: string; reason: string }

export interface Position {
  mint: string;
  symbol: string;
  openedAt: number;
  costSol: number;
  initialRaw: string;
  remainingRaw: string;
  realizedSol: number;
  takeProfitsHit: number;
  valueSol: number;
  buyers: string[];
  sellers: string[];
  noRouteSince: number | null;
  reason: string;
  /** Meilleur gain atteint, en %. */
  peakPct?: number;
  /** Mode réel : sortie décidée, à retenter jusqu'à la vente. */
  exiting?: string;
  /** Mode réel : dernier mouvement confirmé. */
  movedAt?: number;
}

/** Mode réel : achat envoyé dont le résultat n'est pas encore enregistré. */
export interface PendingBuy { at: number; name: string; costSol: number; buyers: string[]; reason: string }

export interface State {
  version: 1;
  startingSol: number;
  cashSol: number;
  paused: boolean;
  day: { date: string; startEquity: number; halted: boolean; narratives: number };
  cursors: Record<string, string>;
  signals: Record<string, { wallet: string; at: number }[]>;
  /** Valorisation au premier achat repéré : le prix de référence du bot. */
  firstFdv?: Record<string, number>;
  positions: Record<string, Position>;
  cooldowns: Record<string, number>;
  pendingBuys?: Record<string, PendingBuy>;
  /** Réglages choisis sur la page. Absents ou `auto` = calculés par le bot d'après le solde. */
  money?: { auto?: boolean; stake?: number; dailyLoss?: number; stopLossPct?: number; takeProfits?: number[]; protectAfterPct?: number };
}
