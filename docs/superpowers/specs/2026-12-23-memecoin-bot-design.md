# Bot memecoin Solana : design (approuvé le 2026-12-23)

## Intention
Suivre des wallets, analyser chaque memecoin (sécurité + narrative) et prendre
des positions sans intervention. Première version : **simulation uniquement**.

## Objectifs
- Suivi : liste de wallets fournie par l'utilisateur, achats/ventes en quasi temps réel.
- Filtre anti-arnaque : liquidité, concentration de l'offre, mint/freeze authority, revente possible.
- Narrative : note par IA (thème, originalité, liens sociaux). Peut bloquer ou réduire, jamais déclencher.
- Entrée : au moins 2 wallets suivis distincts achètent, et les filtres passent.
- Sortie : stop-loss, paliers de profit, durée maximale, vente des wallets suivis.
- Limites : mise fixe, nombre de positions, perte maximale par jour, arrêt d'urgence.
- Telegram : alerte par trade avec raison ; commandes pause et tout vendre.
- Prix réels, argent fictif, frais et glissement comptés.

## Hors périmètre
- Trading réel : aucune clé privée, aucune signature de transaction dans cette version.
- Connexion au compte Axiom.

## Contraintes
- Une donnée de sécurité manquante bloque l'achat.
- Le nom, la description et les liens d'un token sont des données non fiables (injection de prompt).
- L'état survit à un redémarrage.
- Les sorties continuent de fonctionner en pause ou après la limite de perte.

## Approches
1. **Exécution directe sur Solana, simulée d'abord (retenue)** : indépendante d'Axiom, clé locale plus tard.
2. Automatiser le site Axiom : fragile, exige l'accès au compte.
3. Bot Telegram de copy-trading existant : rapide, mais ni narrative ni règles propres.

## Laissé au constructeur
TypeScript sur Node 22, fournisseurs de données, format de stockage, seuils par défaut (configurables).
