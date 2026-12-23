# Bot memecoin (simulation) : plan

**Goal:** bot Solana qui suit des wallets et trade en simulation avec de vrais prix.
**Architecture:** adaptateurs réseau (RPC, DexScreener, Jupiter, Claude, Telegram) autour d'un moteur testable à dépendances injectées. État JSON atomique, journal JSONL.
**Tech Stack:** Node >= 22.18 (TypeScript natif), node:test, zod, @anthropic-ai/sdk.
**Spec:** docs/superpowers/specs/2026-12-23-memecoin-bot-design.md
**Exécution:** directe dans la session (« lance-toi »).

## Global Constraints
- Aucune clé privée ni signature de transaction.
- Donnée de sécurité manquante = pas d'achat.
- Les sorties tournent même en pause ou après la limite de perte.
- Aucun secret (URL RPC, token Telegram) dans les logs.

## Review Focus
- Rug sans route de revente : position passée à zéro après un délai, jamais bloquée.
- Panne réseau : ne doit pas être confondue avec un rug.
- Wallet qui revend pendant l'analyse : achat annulé.
- Airdrop ou transfert : ne compte pas comme un achat.
- Prix qui saute plusieurs paliers d'un coup : tous les paliers franchis sont vendus.

## Tasks
- [x] 1. `config.ts`, `store.ts` : validation, état atomique, erreur claire si corrompu
- [x] 2. `solana.ts` : `parseTrades(tx, wallet)`, `WalletWatcher.poll()`
- [x] 3. `market.ts`, `safety.ts` : `evaluateSafety(facts, cfg)` rend la liste des refus
- [x] 4. `narrative.ts` : note Claude, taille réduite si indisponible
- [x] 5. `engine.ts` : `onTrade`, `tick`, `panic`, limites
- [x] 6. `telegram.ts`, `report.ts`, `index.ts`, README
- [ ] 7. Essai sur les vraies API : fait sauf achat complet (RPC dédié requis), Claude et Telegram (clés requises)
