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

## Ce qui manque

Le fichier s'arrête à 7 min 29, au début du bot 1 h. Je n'ai donc pas ses résultats, ni la liste des marchés conseillés, ni une version 15 min. La vidéo explique que le 15 min échoue à cause des frais (37 % du risque) : il n'y en a pas ici.

## Mes choix

1. **ATR :** la taille se compare à l'ATR de la bougie d'avant, le stop utilise celui de la bougie du signal. C'est ce qui retrouve les exemples de la vidéo : Bitcoin du 9 janvier au 9 février 2023, or du 22 août au 29 décembre 2025.
2. **Marchés :** les 10 du bot, plus le S&P 500 cité dans la vidéo. Le bot 4 h les suit tous. Le bot 1 h ne suit que les 5 marchés de la vidéo (Bitcoin, Ethereum, Solana, or, EUR/USD), car il perd sur les autres.
3. **Prix :** les bougies des 3 cryptos viennent de Deribit (volumes complets, historique depuis 2020), Yahoo en secours. Le volume de l'EUR/USD vient de son contrat à terme. Sans volume, le bot 1 h n'entre pas.
4. **Mise : 0,1 % du compte par trade.** Les limites déjà confirmées ne changent pas (3 % en jeu, −3 % par jour, −6 % par semaine, arrêt complet à −10 %). Règle fixée avant de regarder les gains : sur 2021–2024, la pire baisse doit rester sous les deux tiers de l'arrêt complet. À 0,1 % elle fait 5,6 %, à 0,15 % elle fait 8,2 %. À partir de 0,2 %, presque tous les départs finissent en arrêt complet.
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
| Bot 1 h | 1,60 | 1,55 | 1,24 | 0,88 | 32 % |

Compte entier, les deux bots ensemble, mise de 0,1 % : +32 % de janvier 2025 à décembre 2026, 571 trades, pire baisse 8,3 %, aucun arrêt complet pour un départ en 2021, 2022, 2023, 2024, 2025 ou 2026.

**À savoir avant d'y croire :**
- Trois trades sur quatre perdent. Jusqu'à 32 pertes de suite dans le test.
- Quelques gros trades font le résultat : sans les 3 meilleurs, le facteur du bot 4 h depuis 2025 tombe de 3,0 à 1,6.
- 2022 a perdu avec le bot 4 h. Sur 11 petites cryptos, il ne gagne plus rien depuis 2025 : elles ne sont pas ajoutées.
- L'or et l'EUR/USD ne sont vérifiés que depuis 2024 : aucune source gratuite ne donne plus loin en 4 h.
- Le passé ne garantit rien.
