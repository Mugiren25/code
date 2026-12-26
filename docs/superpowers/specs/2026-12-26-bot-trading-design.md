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
- Amélioration : au premier lancement puis tous les 7 jours, par méthode et famille de marchés. Réglages choisis sur les premiers 70 % des prix, jugés sur les derniers 30 %. Les erreurs les plus fréquentes proposent des variantes. Validée = au moins 30 trades de test, moyenne positive, t ≥ 1 : pleine mise. Positive sans preuve : quart de mise. Sinon : pause. Après 30 trades en démo, essais à blanc compris, une méthode perdante est réduite puis mise en pause.
- Erreurs : stop trop serré, faux signal, gain rendu, mauvais type de marché, temps écoulé, perte normale.
- Backtest (`backtest.ts`) : un seul compte, mêmes règles de risque, réapprentissage chaque semaine avec le passé seulement, essais à blanc compris. Un marché attend un an de prix. 6 dates de départ réparties sur toute la période. Verdict « solide » : le plus long essai a 100 trades et un indice de preuve d'au moins 2, tous les départs gagnent, aucun arrêt complet. La preuve se mesure par semaine, car des trades ouverts ensemble gagnent ou perdent ensemble.
- Prix : les 10 derniers prix en une seule demande par minute (toutes les 15 secondes si la page est ouverte), et un marché par un en secours.
- Sûreté : code d'accès à la page, sauvegarde à chaque trade, 3 copies de secours, prix aberrants refusés, journal sur le disque sans aucune clé, alerte après 5 pannes de suite, après un arrêt brutal ou si des prix manquent 15 minutes, signe de vie chaque matin.
- Page : graphiques en direct de 1 minute à 1 jour (retour en arrière, zoom, moyennes, type de marché, entrées et sorties du bot), carte « Prêt pour l'argent réel ? », actualités, 5 rôles en direct, graphique, trades ouverts, calendrier, refus, méthodes, leçons, replay. Boutons pause, reprendre, tout fermer, réapprendre.
- Telegram : envoi seul, avec le téléphone déjà relié au bot memecoin, ou avec les variables d'environnement.
- Windows : installateur séparé, `INSTALLER-BOT-TRADING.bat`, pour ne pas mettre à jour le bot memecoin en même temps. Le bot est dans un seul fichier du zip. Chaque version a son dossier : la nouvelle ne remplace l'ancienne qu'après un vrai essai de démarrage.

## Résultats mesurés le 26/12/2026
- Apprentissage : 1 combinaison validée sur 20 (élan sur le Nasdaq), 2 à l'essai avec un quart de mise, 17 à blanc. Sur du hasard pur, environ 5 % des combinaisons sont validées par erreur.
- Backtest jusqu'à fin décembre 2026 :

| Départ | Résultat | Trades | Arrêt complet |
|---|---|---|---|
| 11/03/2025 | +37,5 % | 208 | 23/03/2026 |
| 01/07/2025 | +46,4 % | 195 | 23/03/2026 |
| 21/10/2025 | +21,8 % | 207 | 20/03/2026 |
| 10/02/2026 | -7,5 % | 36 | 23/03/2026 |
| 02/06/2026 | -4,1 % | 35 | 07/07/2026 |
| 22/09/2026 | -0,6 % | 34 | non |

- Indice de preuve 1,6 (il faut 2), et janvier et février 2026 font 85 % du gain du premier départ. **Rien n'est prouvé : pas d'argent réel avec ces méthodes.** Les départs se recouvrent, donc ils ne sont pas 6 preuves indépendantes.
- Contrôle : le vrai bot, rejoué en accéléré sur 4 périodes de 30 jours de vrais prix, prend 116 des 118 trades du backtest, avec presque le même résultat. Sur 2 autres périodes avec pannes, prix faux et redémarrages, aucune règle de risque n'est violée.

## Passage en argent réel
Souhaité plus tard, non codé. Conditions : verdict « solide », puis 3 mois et 100 trades gagnants au total en démo, un courtier ouvert au nom de la personne, et sa demande explicite. Il faudra alors un module d'ordres séparé, testé d'abord sur le compte démo du courtier.
