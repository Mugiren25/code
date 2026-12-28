# Bot de trading multi-marchés : notes sur les vidéos

Quatre vidéos TikTok envoyées comme inspiration le 26/12/2026. Notes prises sur des images extraites, sans le son.
Ce sont des idées à tester, pas des preuves : aucune vidéo ne montre un historique suffisant. Le bot construit ensuite est décrit dans `2026-12-26-bot-trading-design.md`.

## 1. @tradewithalgo_robot : retournement sur GBP/USD (bougies de 15 min)
- Vu : chute brutale, remontée rapide, 3 ventes échelonnées (1.27750, 1.27790, 1.27820), 3 objectifs (1.27540, 1.27360, 1.27220), puis rachats échelonnés en bas.
- À reprendre : méthode « retournement après un mouvement violent », entrée et sortie en 3 parties.
- À changer : il renforce une position perdante et aucun stop loss n'est visible. Ici, un seul stop pour les 3 entrées et 1 % du compte risqué au total.
- À vérifier : la méthode doit passer le test sur les prix passés avant de trader en démo.

## 2. @clayde.com / @aitechdaily.hub : cinq bots qui se contrôlent
- Vu : scanner, analyst, brain, risk, executor. Chaque action est contrôlée, et refusée puis corrigée si elle est mauvaise.
- À reprendre : ces 5 rôles, les refus avec leur raison, une page où on les voit travailler en direct, un bilan.
- À changer : ordres envoyés par l'API du compte démo ou à la simulation, pas par des clics sur un site.
- Attention : le total de 1 184 compte des clics contrôlés, pas des gains.

## 3. @josh.castell7 : « 7th Sense », surtout Micro Nasdaq
- Vu : peu de trades, zones d'objectif, stop visible sur plusieurs trades, journal, replay, calendrier des gains.
- À reprendre : calendrier vert et rouge, replay de chaque trade pour classer l'erreur, ne rien faire si le signal est faible.
- Attention : +11 627,68 $ sur 8 trades gagnants sur 8, dont 5 108,46 $ sur des comptes d'évaluation non financés. Échantillon trop petit.
- Règle retenue : pas de jugement sur une méthode avant 30 trades.

## 4. @zkb.trade : plateforme d'analyse
- Vu : carte des ordres en attente, volume par prix, surfaces 3D, zones de gain et de perte. Pas de bot visible qui décide.
- À reprendre : style noir et vert, zones de prix les plus échangées quand le volume est disponible.
- À laisser : carte des ordres en attente (le forex n'a pas de carnet central).
- Attention : « 10 billion % sure » est de la publicité.

## Ce qui a été retenu
- Marchés : or, argent, pétrole, bitcoin, ethereum, solana, EUR/USD, GBP/USD, USD/JPY, et Nasdaq.
- Méthodes : tendance, cassure, retour à la moyenne, élan, retournement après un mouvement violent.
- Risque : 1 % du compte au maximum par trade, stop loss à chaque trade, arrêt de la journée à -3 %.
- Amélioration : comparaison chaque semaine, changement adopté seulement s'il marche aussi sur des prix jamais vus.
- Démo uniquement, aucun code pour l'argent réel. Bot séparé du bot memecoin.
- Compte : simulation interne. Capital.com sera branché plus tard.
