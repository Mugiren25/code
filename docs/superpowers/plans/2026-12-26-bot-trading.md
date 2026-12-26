# Bot de trading multi-marchés : plan

**Spec :** `docs/superpowers/specs/2026-12-26-bot-trading-design.md`. **Exécution :** dans cette session, tests d'abord pour le moteur.
**Contraintes :** Node ≥ 22.18, TypeScript sans compilation, aucune dépendance ajoutée, textes en français, aucun ordre réel.

- [ ] 1. `data.ts` : `parseChart`, `fetchChart`, `merge`. Trous, bougie en cours, doublons.
- [ ] 2. `analysis.ts` : `prepare(candles): Series`, type de marché, sans lecture du futur.
- [ ] 3. `trade.ts` : `openTrade`, `step`, `openR`, `diagnose`. Perte au stop = -1 R frais compris.
- [ ] 4. `methods.ts` : `METHODS`, `signalAt(series, i, method, params)`.
- [ ] 5. `learn.ts` : `backtest`, `learnOne`, `learnAll`.
- [ ] 6. `bot.ts` : les 5 rôles, limites de risque, sauvegarde.
- [ ] 7. `web.ts`, `page.html`, `index.ts`, `report.ts`, raccourci Windows, README.

## À surveiller
- Bot éteint avec un trade ouvert : le stop touché pendant l'arrêt doit compter.
- Marché fermé ou prix en retard : aucune entrée.
- Trou de prix au-delà du stop : sortie au prix d'ouverture, donc perte plus grande que prévu.
- Yahoo en panne pour un marché : les autres continuent.
- Redémarrage : ni trade doublé, ni réapprentissage inutile.
