# Bot memecoin Solana (simulation)

Suit des wallets, vérifie chaque token, note sa narrative et trade **avec de l'argent fictif** aux vrais prix.
Il ne contient aucun code pour signer une transaction et ne demande aucune clé privée.

## Démarrer
Il faut Node 22.18 ou plus récent.

```bash
npm install
cp config.example.json config.json   # mets-y les wallets à suivre (2 minimum)
cp .env.example .env                 # RPC, clés optionnelles
npm run check                        # teste les services
npm start
```

| Commande | Effet |
|---|---|
| `npm run import -- export.json SMART,COPY` | Remplace les wallets suivis par ces groupes d'un export Axiom |
| `npm run report` | Résultats des trades terminés |
| `npm run panic` | Vend tout et met les achats en pause (le bot doit tourner) |
| Colle une CA sur le tableau de bord, ou envoie-la sur Telegram | Dit si le token est vérifié et liste ses risques et garde un historique (`data/ca.json`). Le tableau de bord suit ensuite ses transactions 15 min et cherche des signes de manipulation. N'achète rien |
| Bouton « Téléphone » du tableau de bord | Relie Telegram en collant le token de BotFather, puis en envoyant un code depuis le téléphone (`telegram.json`, jamais committé) |
| Telegram `/status` `/pause` `/resume` `/panic` `/annuler` | Pilotage à distance, `/annuler` arrête le passage automatique en argent réel |

Après `npm run panic` sans Telegram, pour reprendre : arrête le bot, mets `"paused": false` dans `data/state.json`, relance.

## Bot de trading multi-marchés (démo)
Sous Windows, extrais le zip et double-clique sur `INSTALLER-BOT-TRADING.bat` : il crée le raccourci « Bot de trading (demo) » sur le bureau, dans son propre dossier (`%LOCALAPPDATA%\bot-trading`), sans clé et sans toucher au bot memecoin. Ailleurs : `npm run trading`. Page : http://127.0.0.1:4175. Le code d'accès est écrit dans la fenêtre du bot, et le raccourci Windows ouvre la page tout seul. Les deux bots peuvent tourner en même temps.

Le zip se fabrique avec `node deploy/zip.ts Bot-de-trading.zip`. Une mise à jour se prépare à côté de la version en place et ne la remplace qu'après avoir démarré pour de vrai. Relancer l'installation répare un bot abîmé, sans toucher au compte.

- **Page en 7 écrans** : Globe (pays dans l'actualité, prochaines annonces), Graphiques, Quant, Saisons, Pays, Compte rapide et Compte lent. Une bande rouge montre d'abord les alertes du bot, puis les titres du monde. Tout sauf les deux comptes sert à comprendre : le bot ne décide jamais avec.
- **Argent fictif, vrais prix** : or, argent, pétrole, Bitcoin, Ethereum, Solana, EUR/USD, GBP/USD, USD/JPY, Nasdaq et S&P 500. Les cryptos viennent de Deribit (Yahoo et Kraken en secours), le reste de Yahoo Finance. Aucun code ne passe d'ordre réel. Or, argent, pétrole et indices ont environ 10 minutes de retard.
- **Deux comptes séparés de 10 000 €**, chacun avec ses trades et ses boutons Pause et Tout fermer :
  - **Compte lent** : une seule méthode, sur des journées entières. Il achète un marché qui dépasse le plus haut de ses 48 dernières journées, sans levier, jamais à la baisse. Environ 26 trades par an. Sur 25 ans de prix, il aurait gagné environ 3,5 % par an avec une pire baisse de 11 %, et 6 années sur 26 perdent. Règles : `docs/superpowers/specs/2026-12-26-compte-lent-design.md`.
  - **Compte rapide** : les deux bots de la vidéo de TradeIQ (28/12/2026), un en bougies de 4 heures, un en bougies d'une heure. Tout ce qui suit le concerne. Règles, essais et choix : `docs/superpowers/specs/2026-12-28-bot-elan-design.md`.
- **Le signal, une bougie d'élan** : au moins 2 fois le mouvement moyen (ATR), finie dans son dernier quart, et au-delà des 20 bougies d'avant. Le trade s'ouvre au premier prix qui suit la bougie terminée, donc rien ne se redessine.
  - **Bot 4 h** : achat seulement, au-dessus de la moyenne des 200 dernières bougies, stop à 1,5 ATR, sur 8 marchés : tous sauf le forex, que l'auteur déconseille en 4 h et qui perd ici aussi quand les frais doublent.
  - **Bot 1 h** : achat et vente, stop à 3 ATR, dans le sens de la moyenne des 50 dernières journées, avec un volume d'au moins 1,5 fois la moyenne, jamais d'entrée le week-end. Seulement sur or, EUR/USD, Bitcoin, Ethereum et Solana : il perd sur les autres.
  - **Pas de bot 15 minutes** : l'auteur en propose un, qu'il dit lui-même fragile. Essayé sur les vrais prix de 3 cryptos depuis 2020, il perd depuis 2025.
  - **Sortie** : une bougie d'élan dans l'autre sens. Pas d'objectif, et le stop ne bouge jamais.
- **Graphiques en direct**, de 1 minute à 1 jour, 1, 2 ou 4 à la fois : glisse pour remonter le temps, molette ou deux doigts pour le zoom. Repères à cocher (moyennes, niveaux, pivots, séances, trous, VWAP), dessins, entrées et sorties du bot, et gros ordres des cryptos.
- **Limites** : 0,1 % du compte par trade (1 % pour le compte lent), 3 % en jeu au total, arrêt à −3 % par jour, −6 % par semaine, et arrêt complet juste avant −10 % depuis le plus haut (tout est fermé, et toi seul peux reprendre). Près d'une limite, la mise se réduit. Un trou de prix, par exemple le lundi matin, peut quand même faire perdre plus que prévu.
- **Pourquoi une si petite mise** : 2 trades sur 3 au moins sont perdants, jusqu'à 30 de suite dans le test, et jusqu'à 12 trades sont ouverts ensemble. À 0,2 %, la moitié des départs finissent en arrêt complet. L'auteur mesure lui-même une baisse de 26 % avec sa mise de 0,5 %.
- **Examen chaque semaine** : chaque bot rejoue ses règles sur les 2 dernières années, frais compris. S'il perd, il n'ouvre plus de trade jusqu'à ce qu'il gagne à nouveau. Les règles, elles, ne changent jamais toutes seules.
- **Test sur le passé** depuis la page, avec un départ chaque année. Au 28/12/2026, gains divisés par pertes depuis 2025, frais compris, sur les 5 marchés de la vidéo : **2,65 pour le bot 4 h** (auteur : 2,52) et **1,55 pour le bot 1 h** (auteur : 1,83) ; avec des frais doublés, 2,01 et 1,24. Compte entier parti en 2025, avec les marchés de chaque bot : +33 % en 2 ans, pire baisse 7,4 %. **Verdict : pas encore prouvé**, car la chance peut encore expliquer ce gain (indice 1,8, il faut 2) et 2 mois font 66 % du gain. Avant 2024, il n'y a que les 3 cryptos : aucune source gratuite ne donne les heures des autres marchés plus loin.
- **Avant de penser au réel** : un test « solide », 3 mois et 100 trades en démo, une démo gagnante et aucun arrêt complet. Écart, glissement et frais de nuit sont des estimations. Le contrat à terme change plusieurs fois par an, ce qui crée parfois de faux mouvements dans l'historique.
- **Alertes** sur le téléphone relié au bot memecoin, ou avec `TELEGRAM_BOT_TOKEN` et `TELEGRAM_CHAT_ID`. Un message arrive chaque matin après 9 h : s'il manque, le bot est arrêté. Ordinateur éteint, aucune alerte ne peut partir.
- **Sources publiques, sans clé ni compte** : Yahoo Finance, Google Actualités, CFTC (paris des gros acteurs), Deribit (options), Kraken (gros ordres), Banque mondiale (chiffres des pays). Une source en panne affiche « Indisponible » et le reste marche.
- Données dans `data/trading/`, avec 3 sauvegardes. Le compte lent est dans `lent.json`. Pour repartir de zéro, renomme ce dossier. En cas de panne, `journal.txt` garde les messages, sans aucune clé.

## Sur Windows, sans ligne de commande
Extrais le zip, puis double-clique sur `INSTALLER-WINDOWS.bat`. Il installe tout dans `%LOCALAPPDATA%\memecoin-bot`, sans droits administrateur, et crée un dossier `Bot memecoin` sur le bureau.

Le zip se fabrique avec `node deploy/zip.ts --memecoin PolarTrade.zip`. Il prend ton `config.json` s'il est dans ce dossier : garde ce zip pour toi. Comme pour le bot de trading, une mise à jour se prépare à côté de la version en place et ne la remplace qu'après avoir démarré pour de vrai. Relancer l'installation répare un bot abîmé, sans toucher à tes clés, tes réglages ni tes trades.

## Tableau de bord
Quand le bot tourne, ouvre http://127.0.0.1:4173 (4174 en mode réel). La page n'est accessible que depuis cet ordinateur.

## Ethereum et Robinhood (simulation seulement)
En haut de la page, choisis le réseau, colle les adresses `0x` à étudier, enregistre, puis clique sur « Activer les trades auto ». Tant que ce bouton n'est pas activé, le bot observe sans trader. Chaque réseau a son argent fictif, sa liste et ses trades (`data/ethereum`, `data/robinhood`). La sécurité des tokens vient de GoPlus : un token inconnu de GoPlus est refusé. Les prix d'achat et de vente sont estimés à partir de DexScreener. Aucune transaction réelle n'existe sur ces réseaux.

La case « Vérifier un token » marche aussi sur ces réseaux (CoinGecko, GoPlus, DexScreener), avec un historique par réseau (`data/<réseau>/ca.json`).

## Wallets suivis sur Solana
Le bouton « Ajouter des wallets » du tableau de bord ajoute ou enlève des wallets sans redémarrer (60 au maximum), et règle combien doivent acheter le même token. La liste est gardée dans `wallets.json`, qui remplace celle de `config.json` en simulation et en réel. L'argent, les trades et la durée de simulation ne changent pas. Un wallet ajouté est suivi à partir de ce moment-là, et les lectures de contrôle s'espacent avec le nombre de wallets pour ménager la clé RPC.

Quand les crédits RPC sont épuisés, ou sans réponse de Solana depuis 5 minutes, le bot prévient sur Telegram et sur la page, puis quand la connexion revient. Si c'est ta connexion Internet qui est coupée, seul le message de retour peut arriver.

## Les 3 questions avant d'acheter
1. **D'autres vont-ils acheter ?** Refus si le ticker a déjà été fait au moins 10 fois avant, ou si le créateur a lancé 20 tokens ou plus (Solana ; au-delà de 1000, c'est le compte d'une plateforme, ignoré). Un wallet à plus de 10 % était déjà refusé.
2. **Quel est mon prix ?** La capitalisation est notée au premier achat repéré. Refus au-delà de +30 %, ou après une hausse de plus de 50 % en 5 minutes.
3. **Est-ce la bonne version ?** Refus si un token au même ticker ou au même nom est plus gros, avec une vraie liquidité.

Les seuils se changent dans `config.json`, partie `questions` (`"enabled": false` pour tout couper). Un token vérifié par Jupiter passe les questions 1 et 3.

## Risque de rug (RugCheck)

Avant chaque achat sur Solana, et pour chaque CA collée, le bot demande l'avis de RugCheck.xyz : note de risque sur 100, part tenue par des wallets liés entre eux, liquidité bloquée. L'achat est refusé à partir de 40/100, si un piège grave est signalé (créateur qui a déjà fait des rugs, liquidité retirable…) ou si le site ne répond pas. Réglages : `rugcheck.maxScore` et `rugcheck.enabled` dans `config.json`.

Une bonne note ne protège pas d'une chute : au moment du test, aucun des 119 tokens effondrés essayés n'était marqué comme rug.

## Note des wallets
Pour chaque wallet, la page donne le résultat moyen des trades du bot quand il l'a suivi, en % de la mise, sur les 50 derniers. Si plusieurs wallets ont déclenché un achat, le résultat compte pour chacun. Avant 10 trades, pas de jugement. À −5 % de moyenne ou pire, la note est mauvaise : si au moins la moitié des acheteurs sont dans ce cas, la mise est divisée par deux. À −15 % ou pire après 20 trades, la page conseille d'enlever le wallet, sans jamais le faire seule. En argent réel, les trades de la simulation comptent aussi.

## Suivi des tokens refusés
Le bot relit le prix 1 h et 24 h après chaque refus (`data/refused.json`). −30 % ou pire = perte évitée, +50 % ou plus = gain raté. C'est une indication : le stop loss ou un take profit aurait pu vendre avant. Bot éteint à ce moment-là ou prix introuvable : le résultat reste inconnu. Une liquidité tombée sous 1000 $ compte comme une perte totale.

## Bilan du soir
Chaque soir à 21 h, heure de l'ordinateur, Telegram reçoit les gains et pertes, le meilleur wallet, le pire trade et le résultat des refus. Ordinateur éteint : le bilan part au démarrage suivant. Autre heure : `dailyReportHour` dans `config.json`.

## Argent, stop loss et take profit
Par défaut, le bot règle seul la mise (10 % du solde) et la perte maximum du jour (15 % du solde), sans dépasser `config.json` ou les limites de l'activation réelle. Le stop loss et les take profit viennent de `config.json`. Sur la page, décoche « Le bot règle tout seul » pour tout choisir. La protection (`exit.protectAfterPct`) vend un trade qui a bien monté s'il revient au prix d'achat. Rien de tout ça n'empêche une perte. En mode réel, les dépôts et retraits sont détectés seuls quand aucun trade n'est ouvert.

## Passage automatique en argent réel (Solana)
Dans « Passer en argent réel », coche « Passer tout seul ». Le bot bascule quand la simulation a 14 jours, 100 trades terminés et un résultat gagnant, même sans ses 3 meilleurs trades, et que le wallet est approvisionné. Il prévient 2 minutes avant. Revenir en simulation annule l'automatisme. Il faut le lanceur Windows, et les simulations Ethereum et Robinhood s'arrêtent pendant le mode réel.

## Mode réel (désactivé par défaut)
Le guide pas à pas est dans `TUTORIEL-MODE-REEL.html`. En bref : `npm run setup-real` demande la clé privée d'un wallet réservé au bot, puis `npm run start-real` démarre avec de l'argent réel. `npm start` reste toujours en simulation. Clé, limites et historique sont dans `data-live/`, séparés de la simulation. Prévu pour Windows, pas pour l'installateur serveur.

## Sur un serveur (24h/24)
Ubuntu 22.04 ou plus récent, 1 Go de mémoire. Depuis une copie de ce dépôt, avec ton `config.json` dedans (le zip Windows ne suffit pas) :

```bash
sudo bash deploy/install.sh
```

Le script demande les clés, teste les services et démarre le bot, qui redémarre seul après une panne.
Ensuite : `memebot logs`, `memebot report`, `memebot panic`, `memebot resume`, `memebot stop`. Relancer le script avec une nouvelle version met le bot à jour sans toucher à tes clés ni à tes résultats.

## Règles par défaut (`config.json`)
- **Achat** : 2 wallets suivis achètent le même token en 10 minutes, et tous les filtres passent. Mise de 0.2 SOL.
- **Refus** : liquidité sous 15 000 $, création ou gel encore possible, extension de token à risque, un wallet à plus de 10 % ou les 10 premiers à plus de 30 %, aller-retour qui coûte plus de 15 %, donnée manquante.
- **Narrative** : sous 40, refus. De 40 à 69, demi-mise. À partir de 70, mise pleine. Si la note est indisponible, demi-mise.
- **Vente** : -30 %, un wallet suivi vend au moins la moitié de son solde, ou 4 heures. Profits pris à +50 %, +100 % et +300 %.
- **Limites** : 3 positions, 0.5 SOL de perte par jour (jour UTC).

## Limites à connaître
- La simulation est plus optimiste que le réel : ordres ratés, bots plus rapides et MEV ne sont estimés que par `costs`.
- Une route de vente au moment de l'achat ne garantit pas qu'elle existera plus tard.
- Les tokens encore sur la courbe pump.fun sont en général refusés, faute de liquidité publiée.
- Les wallets sont suivis en direct par WebSocket, avec une relecture de contrôle toutes les 1 à 5 minutes selon leur nombre. Les transactions échouées, les simples envois et celles qui ne déplacent aucun token sont ignorés sans être lus. Helius compte aussi les données reçues en direct : un wallet bombardé de fausses transactions peut vider les crédits gratuits du mois à lui seul. Au-delà de 10 Mo de fausses transactions en une heure, le bot te prévient et arrête de le suivre en direct pendant 6 heures : il le vérifie une fois par minute, avec 5 lectures au plus, et peut rater ses trades. Si le direct tombe, ils sont interrogés toutes les 5 secondes. Pendant un arrêt du bot, rien n'est surveillé, et les trades de plus de 10 minutes ne sont pas rattrapés.
- Deux wallets d'une même personne comptent comme deux acheteurs : n'en garde qu'un par personne.
- **Un RPC dédié est nécessaire.** Le RPC public refuse souvent la lecture des plus gros détenteurs (erreur 429). Sans elle, le bot bloque tous les achats.
- `startingBalanceSol` ne compte qu'au premier lancement. Pour repartir de zéro, renomme le dossier `data`.
- La note de narrative appelle l'API Claude, facturée à l'usage (50 analyses par jour au maximum).
