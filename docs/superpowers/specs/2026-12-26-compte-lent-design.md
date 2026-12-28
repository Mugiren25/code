# Compte lent : conception

**But :** faire tourner en démo la méthode lente trouvée par la recherche (`2026-12-26-recherche-methode-lente.md`), sur un deuxième compte fictif de 10 000 €. Même bot, deux pages : « Compte rapide » (celle d'avant) et « Compte lent ». Le compte rapide ne doit pas changer d'un centime.

**Hors sujet :** argent réel, apprentissage du compte lent (trop peu de trades), backtest du compte lent dans la page (2 ans de prix ne suffisent pas : la page montre le calcul sur 25 ans).

## Approches
1. Un deuxième programme : écarté, deux fenêtres à gérer et deux fois les mêmes demandes de prix.
2. Une sixième méthode dans le compte rapide : écarté, elle changerait ses mises et mélangerait les résultats.
3. **Un deuxième compte dans le même bot : retenu.** `src/trading/slow.ts` lit les prix déjà chargés, ne demande rien au réseau, et garde son argent dans `data/trading/lent.json`. Une panne du compte lent reste chez lui.

## Règles
- **Achat** quand une journée finit au-dessus du plus haut des 48 journées d'avant, avec une taille d'au moins 1 ATR 14. Jamais de vente à découvert. Le signal vient de `cassure` dans `methods.ts`.
- **Sortie** : stop à 1,5 ATR, objectif à 1,5 fois la distance du stop, ou 72 jours au plus.
- **Ce réglage a été choisi sans prendre le meilleur** : c'est celui dont le gain et la pire baisse sont les plus proches de la moyenne des 8 réglages de base.
- **Journée** : de 22 h à 22 h UTC, faite avec les bougies d'une heure. Cette heure tombe dans la pause quotidienne des marchés américains, été comme hiver. Les heures du week-end comptent avec lundi, sauf pour les cryptos. Une journée est finie quand la première heure de la suivante est finie.
- **Entrée** au prix du moment, dans les 25 minutes qui suivent une heure terminée, marché ouvert. Ordinateur éteint à la fin de la journée : l'achat reste possible jusqu'à la fin de la journée suivante. Au-delà, le signal est noté comme manqué.
- **Sans levier** : la somme investie est la valeur de la position, 50 % du compte au plus. Frais de 0,5 % par an, et 7,5 % pour le pétrole, car le contrat CL=F lu par le bot cache environ 7 à 8 points par an par rapport au fonds USO.
- **Risque** : mêmes limites que le compte rapide (`risk.ts`), comptées sur le compte lent seulement.
- **Suivi** sur les bougies d'une heure déjà chargées : un stop touché est vu à la fin de l'heure, au prix du stop, ou à l'ouverture s'il y a un trou.
- **Page** : écran « Compte lent » du terminal (`2026-12-26-terminal-design.md`), même code d'accès, mêmes protections. Ses boutons Pause et Tout fermer n'agissent que sur ce compte. Graphique en journées avec la ligne d'achat, distance de chaque marché à cette ligne, et résultat comparé à ce que le passé donnait au même âge.

## Ce qu'on peut attendre
Réglage choisi, prix de la recherche (2001 à 2026), vraies règles de risque. 14 variantes : 7 ordres des marchés, et achat à l'ouverture ou une journée plus tard.

| | Moyenne | Selon la variante |
|---|---|---|
| Gain par an | +3,5 % | 2,9 à 4,5 % |
| Pire baisse | 11 % | 10 à 13 % |
| Trades par an | 26 | 25 à 27 |
| Trades gagnants | 48 % | 47 à 49 % |
| Argent investi en moyenne | 24 % | 22 à 26 % |
| En perte après 1 an | 27 % des départs | |
| Arrêt complet en 4 ans | 14 % des départs | |

- Sans les cryptos : environ +1,6 % par an (une variante).
- Acheter une journée plus tard change le gain de -0,9 à +0,4 point par an selon la variante, -0,1 en moyenne : un ordinateur éteint la nuit ne casse pas la méthode.
- Même 4 ans de démo ne donneront qu'une confirmation faible.

## Vérifié avant la livraison
- **Compte rapide** : rejoué sur 90 jours de vrais prix avec l'ancienne et la nouvelle version, les 545 trades et le solde sont identiques.
- **Compte lent** : ses achats, refus, stops, sorties et soldes ont été recalculés par un programme écrit à part, sur 5 essais de vrais prix, dont 2 avec pannes de réseau et redémarrages. Tout est identique.
