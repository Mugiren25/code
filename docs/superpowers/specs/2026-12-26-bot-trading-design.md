# Bot de trading multi-marchés : conception

**But :** un bot qui trade seul matières premières, cryptos, forex et Nasdaq en démo, qui reconnaît le type de marché, choisit parmi plusieurs méthodes, note ses erreurs et s'améliore. Idées des vidéos : voir `2026-12-26-bot-trading-notes-videos.md`.

**Hors sujet :** argent réel (aucun code), Capital.com pour l'instant, conseils personnalisés. **Échec :** un bot qui affiche de beaux résultats faux, ou qui cache ses pertes.

## Approches
1. Compte démo Capital.com : plus fidèle, mais l'ouverture du compte bloque sur l'identifiant fiscal. Repoussé.
2. **Compte fictif dans le bot, vrais prix Yahoo Finance : retenu**, aucune inscription. Capital.com pourra être branché plus tard.
3. Greffer sur le bot memecoin : écarté, sa logique copie des wallets.

## Règles
- Dossier `src/trading/`, données dans `data/trading/`, page sur `127.0.0.1:4175`, lancé par `npm run trading`. Aucune nouvelle dépendance.
- 10 000 € fictifs. Bougies d'une heure. 10 marchés : or, argent, pétrole, BTC, ETH, SOL, EUR/USD, GBP/USD, USD/JPY, Nasdaq.
- Marché : hausse, baisse, stagne ou violent. Méthodes : tendance, cassure, retour à la moyenne, élan, retournement (3 entrées, un seul stop).
- Risque (`risk.ts`, indépendant des méthodes) : 1 % maximum par trade frais compris (hors trou de prix), 3 % ouverts au total, un trade par marché, plus de nouveau trade après -3 % dans la journée ou -6 % dans la semaine, marge limitée à la moitié du compte. Arrêt complet juste avant -10 % depuis le plus haut : tout est fermé, seule la personne peut reprendre. Près d'une limite, la mise se réduit ; sans la place d'une petite mise (0,25 %), l'arrêt se déclenche, pour ne jamais rester bloqué en silence.
- Le même code fait avancer les trades en test et en démo. Si une bougie touche stop et objectif, c'est le stop qui compte. Écart, glissement et frais de nuit sont estimés.
- Amélioration : au premier lancement puis tous les 7 jours, par méthode et famille de marchés. Réglages choisis sur les premiers 70 % des prix, jugés sur les derniers 30 %. Les erreurs les plus fréquentes proposent des variantes. Validée = au moins 30 trades de test, moyenne positive, t ≥ 1 : pleine mise. Positive sans preuve : quart de mise. Sinon : pause. Après 30 trades en démo, une méthode perdante est réduite puis mise en pause.
- Erreurs : stop trop serré, faux signal, gain rendu, mauvais type de marché, temps écoulé, perte normale.
- Backtest (`backtest.ts`) : un seul compte, mêmes règles de risque, réapprentissage toutes les 4 semaines avec le passé seulement, 6 dates de départ, verdict prudent.
- Sûreté : code d'accès à la page, sauvegarde à chaque trade, 3 copies de secours, prix aberrants refusés, alerte après 5 pannes de suite, après un arrêt brutal ou si des prix manquent 15 minutes, signe de vie chaque matin.
- Page : graphiques en direct de 1 minute à 1 jour, actualités, 5 rôles en direct, graphique, trades ouverts, calendrier, refus, méthodes, leçons, replay. Boutons pause, reprendre, tout fermer, réapprendre.
- Telegram : envoi seul, avec le téléphone déjà relié au bot memecoin, ou avec les variables d'environnement.
- Windows : installateur séparé, `INSTALLER-BOT-TRADING.bat`, pour ne pas mettre à jour le bot memecoin en même temps.

## Résultats mesurés le 26/12/2026
- Apprentissage : 0 combinaison validée sur 20, 3 à l'essai avec un quart de mise, 17 à blanc. Sur du hasard pur, environ 5 % des combinaisons sont validées par erreur.
- Backtest de mars 2025 à décembre 2026, selon le départ : +11,7 %, -9,4 %, +11,1 %, +17,6 %, +10,6 %, +13,1 %. Arrêt complet atteint dans les 6 cas, indice de preuve 0,8. **Rien n'est prouvé : pas d'argent réel avec ces méthodes.**
- Ces départs vivent la même période, donc ils ne sont pas 6 preuves indépendantes.

## Passage en argent réel
Souhaité plus tard, non codé. Conditions : verdict « solide », puis 3 mois et 100 trades gagnants au total en démo, un courtier ouvert au nom de la personne, et sa demande explicite. Il faudra alors un module d'ordres séparé, testé d'abord sur le compte démo du courtier.
