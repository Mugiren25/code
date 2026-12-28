# Terminal : la page du bot, dans le style de la vidéo

## Demande

« Tu peux pas faire un terminal qui ressemble à ça », avec une vidéo TikTok (compte NQtrades) : fond noir, bande rouge des infos, horloges des bourses, menu d'icônes à gauche, prix qui défilent en bas, globe 3D, graphiques, page « Quant », saisons, pays. Et avant : « le même bot, mais en deux pages différentes » pour les deux comptes.

## Ce qui change pour l'utilisateur

Même bot, même raccourci, même adresse (`http://127.0.0.1:4175`). La page devient un terminal avec 7 écrans, choisis dans le menu de gauche :

| Écran | Contenu |
|---|---|
| Globe | globe 3D ou carte, pays les plus cités, infos et chiffres du pays choisi, mes marchés, prochaines annonces |
| Graphiques | 1, 2 ou 4 graphiques, repères à cocher, dessin, gros ordres des cryptos |
| Quant | répartition des journées, surface 3D des options Bitcoin, taux américains en 3D, paris des gros acteurs, peur et taux, carte des gains, corrélations |
| Saisons | année moyenne contre année en cours, mois, jours de la semaine, tableau par année |
| Pays | croissance, inflation, chômage, échanges, richesse, avec les courbes |
| Compte rapide | tout ce que montrait l'ancienne page |
| Compte lent | le deuxième compte, avec ses propres boutons |

En haut : horloges de Tokyo, Londres et New York, valeur des deux comptes. En dessous : la bande rouge, avec les alertes du bot d'abord, puis les titres du monde. En bas : les prix qui défilent.

## Règles

1. **Affichage seulement.** Le bot ne décide jamais avec les infos, le calendrier, les options ou les chiffres des pays. Le compte rapide et le compte lent gardent leurs règles.
2. **Que du vrai.** Aucune donnée inventée. Une source en panne affiche « indisponible » et laisse les autres marcher. Ses derniers chiffres restent au plus 4 fois leur durée normale, ou une heure.
3. **À la demande.** Une source n'est lue que si son écran est ouvert, puis gardée en mémoire. Page fermée = aucune demande en plus, donc le bot n'est pas ralenti.
4. **Aucune clé, aucun compte.** Toutes les sources sont publiques et gratuites.
5. **Pas de site extérieur dans la page.** Police, drapeaux et carte sont dans le bot. Les scripts viennent seulement du bot.

## Sources

| Donnée | Source | Gardée |
|---|---|---|
| Titres du monde, de l'économie et d'un pays | flux RSS de Google Actualités, usage personnel | 5 à 10 min |
| Prochaines annonces importantes | calendrier de Yahoo Finance | 1 h |
| Taux américains, VIX, dollar, longues périodes | Yahoo Finance | 15 min à 12 h |
| Paris des gros acteurs (COT) | CFTC, le régulateur américain | 6 h |
| Volatilité des options Bitcoin et Ethereum | Deribit | 10 min |
| Gros ordres Bitcoin, Ethereum, Solana | Kraken, transactions réelles | 10 s |
| Croissance, inflation, chômage… | Banque mondiale | 14 jours, sur le disque |

Le FMI, montré dans la vidéo, refuse l'accès aux programmes : la Banque mondiale le remplace. La surface de volatilité du Nasdaq demande un abonnement : celle du Bitcoin est publique. Le détail des ordres sur l'or, le forex ou le Nasdaq est payant : il est montré pour les cryptos seulement.

## Fichiers

- `sources.ts` : lecture et nettoyage de chaque source. `countries.ts` : pays reconnus dans un titre. `stats.ts` : calculs. `terminal.ts` : mémoire et assemblage. `web.ts` : adresses.
- `page/` : `index.html`, `style.css`, `terminal.js` (cadre, menu, bande rouge), `base.js` (outils communs), `graphe.js` (bougies), `courbes.js` (barres, lignes, surfaces 3D), `globe.js`, `graphiques.js`, `ecrans.js` (quant, saisons, pays), `comptes.js`, plus la police, les drapeaux, les contours des pays et leurs licences.
