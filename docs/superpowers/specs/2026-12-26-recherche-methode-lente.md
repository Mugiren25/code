# Recherche : des méthodes plus solides sur 20 à 30 ans de prix

26/12/2026. Recherche seule : le code du bot n'a pas changé.

**Réponse : une méthode sur 14 passe toutes les conditions. C'est la « Cassure » du bot, sur des bougies d'un jour, à l'achat seulement, sans levier. Gain passé : environ +4 % par an, pire baisse environ 10 %.**

## Ce qui a été fixé avant de voir les résultats

- **Prix** : bougies d'un jour, Yahoo Finance, nettoyées. USD/JPY depuis 1996, or, argent et Nasdaq depuis 2000, EUR/USD et GBP/USD depuis 2003, pétrole depuis 2006 (fonds USO, car le contrat CL=F cache environ 7 points de frais par an), Bitcoin depuis 2014, Ethereum depuis 2017, Solana depuis 2020.
- **32 marchés témoins** jamais utilisés pour choisir : 6 indices, 9 devises, 10 matières premières, 2 obligations, 5 cryptos.
- **Ordre passé à l'ouverture suivante**, frais compris. Deux versions : achat et vente avec les frais du bot, ou achat seulement sans levier avec 0,5 % de frais par an.
- **Méthodes** : réglages publiés, aucun réglage fait ici. Pour les 5 méthodes du bot, moyenne de ses 8 réglages de base.
- **7 conditions, toutes obligatoires**. A : preuve d'au moins 3. B : gagnante sur 3 périodes sur 4. C : preuve d'au moins 2 sur les témoins. D : 80 % des réglages voisins gagnants, preuve médiane d'au moins 2. E : preuve d'au moins 1,5 avec des frais doublés. F : preuve d'au moins 2 sans le meilleur marché, et sans les cryptos. G : meilleure que 95 % des mêmes positions décalées au hasard dans le temps.

« Preuve » = gain moyen par semaine comparé à la chance. Sous 2, le hasard peut suffire.

## Résultats

| Méthode | Preuve, achat et vente, frais du bot | Preuve, achat seul, sans levier | Conditions passées sans levier |
|---|---|---|---|
| **Cassure du bot, bougies d'un jour** | 1,4 | **4,7** | **les 7** |
| Tendance 12 mois | 0,2 | 3,5 | 6 (pas G : 89 %) |
| Tendance 1+3+12 mois | 0,1 | 3,0 | 6 (pas G : 86 %) |
| Au-dessus de la moyenne 200 | 1,1 | 2,9 | 5 |
| Moyennes 50/200 | -0,8 | 2,8 | 5 |
| Élan du bot | -1,8 | 2,5 | 3 |
| Cassure 55 jours, sortie 20 | -0,3 | 2,3 | 4 |
| Cassure 20 jours, sortie 10 | -0,9 | 2,1 | 4 |
| Achat des creux RSI(2) | -0,4 | 1,7 | 3 |
| Retour à la moyenne du bot | -3,2 | 1,6 | 1 |
| Tournant du mois (Nasdaq) | 0,8 | 1,5 | 2 |
| Tendance du bot | -1,8 | 1,3 | 2 |
| Retournement du bot | -1,7 | 0,0 | 0 |
| Bollinger contre le mouvement | -4,1 | -0,8 | 0 |
| Repère : acheter et garder | -0,1 | 2,3 | 4 |

Les frais de nuit font tout tomber, pas l'écart de prix : pour la tendance 12 mois, la preuve passe de 2,9 sans frais à 2,8 avec l'écart seul, et à 0,2 avec les frais de nuit seuls.

## La méthode retenue

Achat à l'ouverture suivante quand une bougie d'un jour finit au-dessus du plus haut des 48 bougies d'avant (et pas la veille), avec une taille d'au moins 1 ou 1,6 fois l'ATR 14. Stop à 1,5 ou 2,5 ATR, objectif à 1,5 ou 3 fois la distance du stop, sortie après 72 jours au plus. Jamais de vente à découvert. C'est `cassure` dans `src/trading/methods.ts`, avec `holdHours × 24`.

Compte de 10 000 €, vraies règles du bot (1 % par trade, 3 % en jeu, 50 % investi au plus, arrêt à -10 %), de juillet 2001 à décembre 2026, un départ chaque mois, moyenne des 8 réglages :

| | 10 marchés | sans les cryptos | mise de 0,5 % |
|---|---|---|---|
| Gain par an | +4,2 % (3,4 à 5,5 selon le réglage) | +1,6 % | +2,7 % |
| Pire baisse | 10 % (12 % au pire) | 11 % | 7 % |
| En perte après 1 an | 27 % des départs | 37 % | 25 % |
| Arrêt complet en 3 ans | 8 % des départs | 6 % | 0 % |

Gain et pire baisse sont mesurés sur les 25 ans sans déclencher l'arrêt complet. Acheter et garder avec la même part investie : +2,9 % par an, pire baisse 14 %.

## Contrôles faits après coup

- Code réécrit à part : mêmes trades sur 80 réglages comparés, et +4,5 % par an au lieu de +4,2 % pour le compte. Ce contrôle a trouvé une erreur dans mon premier calcul (les ventes n'étaient pas filtrées), corrigée ici.
- Zone de 20 à 100 jours et durée de 36 à 108 jours : les 21 combinaisons gagnent, preuve de 4,6 à 5,5 (3,4 à 4,6 sur les témoins).
- Preuve par trimestre au lieu de par semaine : 3,9, et 2,6 sur les témoins.
- Autres sources de prix (fonds GLD, SLV, QQQ, FXE, FXB, FXY, contrat CL=F) : gain moyen proche, toujours positif.

## Limites

- Le gain vient surtout des cryptos, choisies aujourd'hui parce qu'elles ont monté.
- Rien sur le forex (4 paires gagnantes sur 12), ni sur les matières premières témoins (4 sur 10).
- Environ la moitié du gain vient de la hausse générale : des achats au hasard avec les mêmes stops en font 52 %.
- Avec les frais de nuit complets, l'achat seul ne passe plus : preuve 3,0, mais 0,8 sur les témoins.
- La démo ne pourra pas confirmer le gain avant 4 ans environ.

## Frais de Capital.com, lus par recherche web, à revérifier au branchement

- Avec un levier de 1:1, pas de frais de nuit sur la plupart des marchés (sauf gaz naturel, cacao, VIX) : https://capital.com/en-eu/ways-to-trade/fees-and-charges
- Cryptos avec levier : 22,5 % par an à l'achat, +5 % à la vente : https://capital.com/en-int/ways-to-trade/pricing
- Achat et vente recalculés avec ces frais publiés : aucune des 6 méthodes de tendance ne dépasse une preuve de 1,7.
