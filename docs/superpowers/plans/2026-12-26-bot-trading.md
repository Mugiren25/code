# Bot de trading multi-marchés : plan

**Spec :** `docs/superpowers/specs/2026-12-26-bot-trading-design.md`. **Exécution :** dans cette session, tests d'abord pour le moteur.
**Contraintes :** Node ≥ 22.18, TypeScript sans compilation, aucune dépendance ajoutée, textes en français, aucun ordre réel.

- [x] 1. `data.ts` : `parseChart`, `fetchChart`, `merge`. Trous, bougie en cours, doublons.
- [x] 2. `analysis.ts` : `prepare(candles): Series`, type de marché, sans lecture du futur.
- [x] 3. `trade.ts` : `openTrade`, `step`, `openR`, `diagnose`. Perte au stop = -1 R frais compris.
- [x] 4. `methods.ts` : `METHODS`, `signalAt(series, i, method, params)`.
- [x] 5. `learn.ts` : `backtest`, `learnOne`, `learnAll`.
- [x] 6. `bot.ts` : les 5 rôles, limites de risque, sauvegarde.
- [x] 7. `web.ts`, `page.html`, `index.ts`, `report.ts`, raccourci Windows, README.

- [x] 8. Plan court confirmé : 8 corrections de sécurité, limites -6 % et -10 % (`risk.ts`), backtest du bot entier (`backtest.ts`), installateur Windows séparé.
- [x] 9. Ajout demandé : graphiques en direct et actualités (`news.ts`) sur la page.
- [x] 10. Backtest rendu fidèle au vrai bot, contrôlé en rejouant le vrai bot en accéléré.
- [x] 11. Graphiques : retour en arrière, zoom, moyennes, type de marché, entrées et sorties. Carte « Prêt pour l'argent réel ? ».
- [x] 12. Installation, lancement, coupure et mise à jour testés sur un vrai Windows (`test/windows.ps1`, `.github/workflows/windows.yml`).

## Laissé pour plus tard
SQLite, Grafana et Prometheus, Slack et email, Capital.com, argent réel.

## À surveiller
- Bot éteint avec un trade ouvert : le stop touché pendant l'arrêt doit compter.
- Marché fermé ou prix en retard : aucune entrée.
- Trou de prix au-delà du stop : sortie au prix d'ouverture, donc perte plus grande que prévu.
- Yahoo en panne pour un marché : les autres continuent.
- Redémarrage : ni trade doublé, ni réapprentissage inutile.
