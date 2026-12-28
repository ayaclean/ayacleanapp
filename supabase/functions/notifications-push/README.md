# Notifications push — déploiement

Notifications dans l'appli Ayana Clean, même quand elle est fermée :
**nouveau ticket créé**, **ticket fermé** (statut « Résolu ») et
**agent qui pointe** (arrivée / départ). Tous les appareils abonnés
reçoivent les trois types, y compris celui qui a créé le ticket.

## Principe (100 % gratuit, aucun nouveau compte)

Web Push est le standard gratuit des navigateurs : Apple et Google
acheminent les notifications, sans service tiers, sans carte bancaire.

1. Dans l'appli, le bouton **🔔 en bas à gauche** (visible après
   connexion) active les notifications sur l'appareil. L'appli demande la
   clé publique VAPID à l'Edge Function, s'abonne auprès du service push
   du téléphone, puis enregistre l'abonnement dans la table
   `push_subscriptions`. Un bouton « Envoyer un test » vérifie la chaîne.
2. Des déclencheurs Postgres (`supabase/notifications.sql`) appellent
   l'Edge Function `notifications-push` à chaque ticket créé / fermé et
   chaque pointage, avec un secret partagé en en-tête.
3. La fonction envoie la notification chiffrée à chaque appareil abonné
   et supprime les abonnements expirés (404 / 410).

Les clés VAPID sont **générées par la fonction au premier appel** et
rangées dans la table `push_config`, verrouillée (RLS activée, aucune
politique : seul le rôle `service_role` de la fonction peut la lire).
La clé privée ne quitte jamais le serveur : elle n'est ni dans ce dépôt,
ni dans l'appli, ni à copier à la main. Aucun secret à créer dans
Edge Functions → Secrets pour cette fonction.

## Conditions côté téléphone

- **iPhone** : iOS 16.4 ou plus, appli **installée sur l'écran
  d'accueil** (Partager → Sur l'écran d'accueil) et ouverte depuis son
  icône. Dans un onglet Safari, les notifications n'existent pas :
  l'appli l'explique dans le panneau 🔔. L'autorisation se demande au
  toucher du bouton, jamais automatiquement.
- **Android** : ouvrir l'appli (Chrome), toucher 🔔, accepter
  l'autorisation. L'installation sur l'écran d'accueil est recommandée
  mais pas obligatoire pour recevoir les notifications.

## Déployer (après le feu vert de Yassine, dans cet ordre)

1. **SQL** : Supabase Dashboard → projet « ayaclean's Project » →
   **SQL Editor** → coller tout `supabase/notifications.sql` → **Run**.
   Cela crée les tables, les politiques et les déclencheurs.
   Vérifier qu'aucune erreur ne s'affiche (extension `pg_net` incluse).
2. **Edge Function** : Dashboard → **Edge Functions** →
   « Deploy a new function », nom exact `notifications-push`, coller le
   contenu de `index.ts` de ce dossier, **Verify JWT : OFF**
   (« Verify JWT with legacy secret » désactivé, comme `assistant-ia`,
   car l'appli s'authentifie avec la clé publique publishable et les
   déclencheurs avec leur secret partagé).
3. **Appli** : fusionner la PR notifications (bouton 🔔, service worker
   cache v8 avec réception push). GitHub Pages publie tout seul.
4. **Tester** : ouvrir l'appli depuis l'icône de l'écran d'accueil,
   se connecter, toucher 🔔 → « Activer les notifications » → accepter,
   puis « Envoyer un test ». Ensuite créer un ticket de test et
   vérifier la notification appli fermée.

Ordre important : SQL et fonction **avant** la fusion de l'appli, sinon
le bouton 🔔 répondra « serveur injoignable » tant que la fonction
n'existe pas (sans casser le reste de l'appli).

## Limites honnêtes

- Même posture de sécurité que le reste de l'appli : authentification
  côté navigateur, rôle anon en écriture sur `push_subscriptions`
  (enregistrer / supprimer un abonnement, mais pas les lister : aucune
  politique SELECT). Sans la clé privée VAPID, personne ne peut envoyer
  de notification à ces abonnements ; le pire cas est une suppression
  d'abonnements, réparable en réactivant dans l'appli. À durcir avec
  Supabase Auth + RLS par rôle avant de vrais clients (voir
  `SECURITY.md`).
- Tout le monde abonné reçoit tout : pas encore de réglage par personne
  ou par type d'événement. À ajouter plus tard si Yassine le demande.
- Si les clés VAPID de `push_config` sont un jour supprimées, les
  abonnements existants deviennent invalides : chaque appareil devra
  désactiver puis réactiver les notifications.
- L'icône de notification est `icons/icon.svg` ; sur certains Android
  elle peut s'afficher en icône générique, le texte reste correct.
