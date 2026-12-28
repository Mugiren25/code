# Compte rapide : les deux bots de la vidéo de TradeIQ

Demande du 28 décembre 2026 : « Refait le bot en lui appliquant toute les instructions de la vidéo ». La vidéo s'appelle « Claude AI Built This Trading Bot (15m, 1h, 4h) ». Ce document dit ce que le bot fait, ce que j'ai choisi moi-même, et ce que j'ai mesuré sur de vrais prix. Le compte reste fictif.

## Règles de la vidéo, appliquées telles quelles

**La bougie d'élan.** Trois conditions sur une seule bougie terminée. Pour une vente, tout est inversé.
1. Du plus bas au plus haut, elle fait au moins 2 ATR.
2. Elle finit dans le quart du haut.
3. Elle finit au-dessus du plus haut des 20 bougies d'avant.

| | Bot 4 h | Bot 1 h |
|---|---|---|
| Sens | achat seulement | achat et vente |
| Filtre | au-dessus de la moyenne EMA 200 | en semaine, dans le sens de la moyenne EMA 50 des journées, volume d'au moins 1,5 fois la moyenne |
| Stop | 1,5 ATR | 3 ATR |

- **Sortie :** une bougie d'élan dans l'autre sens. Pas d'objectif, pas de stop suiveur, pas de seuil de rentabilité. Un seul stop, qui ne bouge jamais.
- **Prudence du test :** signal à la fin de la bougie, ordre à l'ouverture suivante, rien ne se redessine, tous les frais comptés, puis frais doublés. Les réglages viennent de 2021–2024, le jugement de la suite.

## La suite de la vidéo

Le fichier reçu s'arrête à 7 min 29, au début du bot 1 h, et la suite n'a pas été retrouvée. L'auteur a publié son script : [Impulse Breakout Bot [TradeIQ]](https://www.tradingview.com/script/xKUWfFq9-Impulse-Breakout-Bot-TradeIQ/). Le site n'est pas accessible d'ici : je n'en ai lu que les extraits donnés par un moteur de recherche. Les règles des bots 4 h et 1 h y sont les mêmes que ci-dessus. Le script ajoute :

- **Volume du bot 1 h :** comparé à la moyenne de 20 bougies, comme ici.
- **Marchés conseillés :** Bitcoin, Ethereum, BNB et or en 4 h ; Bitcoin, Solana, BNB et Chainlink en 1 h. **Déconseillés en 4 h :** EUR/USD, GBP/USD, USD/JPY et Dogecoin.
- **Un bot 15 min :** achat seulement, au-dessus de la moyenne EMA 50 des bougies de 4 h, stop à 6 ATR. L'auteur le dit fragile, et sa vidéo montre des versions 15 min qui échouent à cause des frais (37 % du risque).
- **Pire baisse de son bot 4 h selon la mise :** 14 % à 0,25 %, 26 % à 0,5 %, 45 % à 1 %. C'est pourquoi la mise reste à 0,1 % ici.

J'ai essayé chaque conseil sur nos prix, frais du bot compris. Les conditions étaient écrites avant de regarder les chiffres, et aucun réglage n'a été retouché ensuite.

| Conseil | Condition fixée d'avance | Mesure (gains divisés par pertes) | Décision |
|---|---|---|---|
| Pas de forex en 4 h | le suivre, sauf si les 3 paires font plus de 1,3 avec des frais doublés | 0,74 avec des frais doublés, 1,06 sans (68 trades) | **forex retiré du bot 4 h** |
| Ajouter BNB | gagner avant et après 2025, frais doublés | 1,37 depuis 2025, mais seulement 10 trades avant, perdants : ses prix commencent en octobre 2024 | pas ajouté |
| Ajouter Chainlink en 1 h | la même | 0,75 depuis 2025 | pas ajouté |
| Bot 15 min (Bitcoin, Ethereum, Solana) | au moins 1,1 depuis 2025, et plus de 1 avec des frais doublés | 1,29 avant 2025, puis 0,94 (544 trades), et 0,69 avec des frais doublés | pas ajouté |

Retirer le forex du bot 4 h change peu le compte : +33,2 % au lieu de +32,2 % pour un départ en 2025, +98,9 % au lieu de +99,7 % pour un départ en 2021. L'EUR/USD reste suivi par le bot 1 h, et les 3 paires par le compte lent. Un trade 4 h déjà ouvert sur une de ces paires garde son stop et sa sortie.

## Mes choix

1. **ATR :** la taille se compare à l'ATR de la bougie d'avant, le stop utilise celui de la bougie du signal. C'est ce qui retrouve les exemples de la vidéo : Bitcoin du 9 janvier au 9 février 2023, or du 22 août au 29 décembre 2025.
2. **Marchés :** les 10 du bot, plus le S&P 500 cité dans la vidéo. Le bot 4 h les suit tous, sauf le forex. Le bot 1 h ne suit que les 5 marchés de la vidéo (Bitcoin, Ethereum, Solana, or, EUR/USD), car il perd sur les autres.
3. **Prix :** les bougies des 3 cryptos viennent de Deribit (volumes complets, historique depuis 2020), Yahoo en secours. Le volume de l'EUR/USD vient de son contrat à terme. Sans volume, le bot 1 h n'entre pas.
4. **Mise : 0,1 % du compte par trade.** Les limites déjà confirmées ne changent pas (3 % en jeu, −3 % par jour, −6 % par semaine, arrêt complet à −10 %). Règle fixée avant de regarder les gains : sur 2021–2024, la pire baisse doit rester sous les deux tiers de l'arrêt complet. À 0,1 % elle fait 6,0 %, à 0,15 % elle fait 8,8 %. À 0,2 %, 3 départs sur 6 finissent en arrêt complet.
5. **Valeur prudente :** les limites de perte regardent l'argent encaissé moins les pertes en cours. Rendre un gain pas encore encaissé ne déclenche rien, sinon les longs trades de la vidéo seraient coupés.
6. **Un trade par marché et par bot.** Les deux bots peuvent être sur le même marché.
7. **L'examen remplace l'apprentissage.** Chaque semaine, le bot rejoue ses règles sur les 2 dernières années, frais normaux puis doublés. Un bot qui perd sur au moins 30 trades n'ouvre plus rien, jusqu'à ce qu'il gagne à nouveau. Les règles elles-mêmes ne changent jamais. Écarter les marchés un par un a été essayé : cela n'améliore rien.
8. **Le compte est gardé :** solde, historique et trades ouverts de l'ancienne version, qui finissent avec leur stop et leur objectif. Les compteurs de « Prêt pour l'argent réel ? » repartent de zéro, car la méthode a changé.
9. Le compte lent ne change pas.

## Résultats mesurés, frais compris

Facteur = gains divisés par pertes. 1 R = la somme risquée sur un trade.

| | 5 marchés, avant 2025 | depuis 2025 | frais doublés | 6 autres marchés | gagnants |
|---|---|---|---|---|---|
| Vidéo, 4 h | 3,81 | 2,52 | 2,17 | 1,78 (9 marchés) | 22 % |
| Bot 4 h | 5,17 | 2,65 | 2,01 | 1,57 | 25 % |
| Auteur, 1 h | 1,44 | 1,83 | | 1,19 | 30 à 37 % |
| Bot 1 h | 1,60 | 1,55 | 1,24 | 0,88 | 32 % |

Pour comparer à marchés égaux, ce tableau compte le forex, même en 4 h. Sur ses 8 marchés, le bot 4 h fait 2,58 depuis 2025, et 2,04 avec des frais doublés (140 trades).

Compte entier, les deux bots ensemble sur leurs marchés, mise de 0,1 % : +33 % de janvier 2025 à décembre 2026, 519 trades, pire baisse 7,4 %, aucun arrêt complet pour un départ en 2021, 2022, 2023, 2024, 2025 ou 2026.

**À savoir avant d'y croire :**
- Trois trades sur quatre perdent. Jusqu'à 30 pertes de suite dans le test.
- Quelques gros trades font le résultat : sans les 3 meilleurs, le facteur du bot 4 h depuis 2025 tombe de 2,6 à 1,4.
- 2022 a perdu avec le bot 4 h. Sur 11 petites cryptos, il ne gagne plus rien depuis 2025 : elles ne sont pas ajoutées.
- L'or et l'EUR/USD ne sont vérifiés que depuis 2024 : aucune source gratuite ne donne plus loin en 4 h.
- Le passé ne garantit rien.
