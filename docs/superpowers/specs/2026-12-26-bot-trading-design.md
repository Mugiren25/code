# Bot de trading multi-marchés : conception

**But :** un bot qui trade seul matières premières, cryptos, forex et Nasdaq en démo, qui reconnaît le type de marché, choisit parmi plusieurs méthodes, note ses erreurs et s'améliore. Idées des vidéos : voir `2026-12-26-bot-trading-notes-videos.md`.

**Hors sujet :** argent réel (aucun code), Capital.com pour l'instant, conseils personnalisés. **Échec :** un bot qui affiche de beaux résultats faux, ou qui cache ses pertes.

## Approches
1. Compte démo Capital.com : plus fidèle, mais l'ouverture du compte bloque sur l'identifiant fiscal. Repoussé.
2. **Compte fictif dans le bot, vrais prix Yahoo Finance : retenu**, aucune inscription.
3. Greffer sur le bot memecoin : écarté, sa logique copie des wallets.

## Règles
- Dossier `src/trading/`, données dans `data/trading/`, page sur `127.0.0.1:4175`, lancé par `npm run trading`. Aucune nouvelle dépendance.
- 10 000 € fictifs. Bougies d'une heure. 10 marchés : or, argent, pétrole, BTC, ETH, SOL, EUR/USD, GBP/USD, USD/JPY, Nasdaq.
- Marché : hausse, baisse, stagne ou violent. Méthodes : tendance, cassure, retour à la moyenne, élan, retournement (3 entrées, un seul stop).
- Risque : 1 % maximum par trade frais compris (hors trou de prix), 3 % ouverts au total, un trade par marché, plus d'achat ni de vente à découvert après -3 % dans la journée, marge limitée à la moitié du compte.
- Le même code fait avancer les trades en test et en démo. Si une bougie touche stop et objectif, c'est le stop qui compte. Écart, glissement et frais de nuit sont estimés.
- Amélioration : au premier lancement puis tous les 7 jours, par méthode et famille de marchés. Réglages choisis sur les premiers 70 % des prix, jugés sur les derniers 30 %. Les erreurs les plus fréquentes proposent des variantes. Validée = au moins 30 trades de test, moyenne positive, t ≥ 1 : pleine mise. Positive sans preuve : quart de mise. Sinon : pause. Après 30 trades en démo, une méthode perdante est réduite puis mise en pause.
- Erreurs : stop trop serré, faux signal, gain rendu, mauvais type de marché, temps écoulé, perte normale.
- Page : 5 rôles en direct, graphique, trades ouverts, calendrier, refus, méthodes, leçons, replay. Boutons pause, reprendre, tout fermer, réapprendre.
- Telegram : envoi seul, avec le téléphone déjà relié au bot memecoin.
