# Assistant IA — déploiement de l'Edge Function

L'assistant IA de l'appli Ayana Clean (widget flottant ✨ en bas à droite,
visible sur tous les écrans après connexion) repose sur cette Edge Function
Supabase (`assistant-ia`). Elle appelle l'API Groq avec le secret
`GROQ_API_KEY` (enregistré dans Edge Functions → Secrets le 25/12/2026) et
renvoie à l'appli une action structurée que l'appli exécute elle-même
(insert/update/delete Supabase + état local), ou une réponse de consultation.
La clé Groq ne quitte jamais le serveur.

Ce que l'assistant sait faire (en français, historique de conversation pris
en compte) :

- **Tickets** : créer, fermer, modifier (priorité, statut, agent attribué,
  titre, étage, catégorie, description, bâtiment), supprimer.
- **Bâtiments** : créer, modifier (nom, adresse, étages, client, contact),
  supprimer (tickets détachés, pas supprimés).
- **Agents** : créer (mot de passe temporaire généré par l'appli et affiché
  une fois dans le chat), modifier (nom, e-mail, téléphone, statut),
  supprimer (pointages supprimés, tickets détachés).
- **Consultation** : « combien de tickets ouverts ? », « qui est en
  service ? », « quels tickets à la Tour Horizon ? », « qui a pointé ? »…
- **Suppressions** : toujours une confirmation « Oui, supprimer / Non,
  annuler » dans le chat avant exécution.
- Demande floue ou ambiguë : question de clarification, rien n'est créé.

Modèle gratuit Groq : `openai/gpt-oss-120b` (les modèles Llama ne sont plus
sur le plan gratuit depuis août 2026). Quota gratuit au 25/12/2026 :
environ 100 demandes/jour, 10/minute, 8 000 tokens/minute, pour toute
l'organisation Groq.

## Historique / bug du 25/12/2026 (« impossible d'envoyer »)

La v1 (panneau dans l'onglet Tickets, tickets créer/fermer) a été déployée
le 25/12/2026 au soir, mais le point de terminaison de la fonction ne
répondait pas : un simple GET restait sans réponse plus de 45 s, alors que
`/functions/v1/` répondait 404 en 0,6 s, une fonction inexistante 404 en
0,36 s et le REST du même projet en ~0,5 s. L'appli n'avait aucun timeout :
le bouton restait bloqué sur « … » sans message. La v2 corrige côté appli
(timeout 30 s, « L'assistant réfléchit… », erreur explicite avec cause) et
côté fonction (timeout Groq 25 s). **Redéployer la fonction (ci-dessous) est
nécessaire** : si elle ne répond toujours pas après redéploiement, regarder
les logs dans le tableau de bord (Edge Functions → assistant-ia → Logs).

## Redéployer via le tableau de bord Supabase (recommandé, sans CLI)

1. Ouvrir le projet Supabase « ayaclean's Project » → **Edge Functions** →
   **assistant-ia** → **Code** (ou « Deploy a new function » si elle
   n'existe plus, nom exact `assistant-ia`).
2. Remplacer tout le contenu de `index.ts` par celui de ce dossier
   (supprimer l'éventuel fichier modèle d'exemple, ne garder que ce code).
3. Vérifier que **Verify JWT** est désactivé (réglages de la fonction,
   « Verify JWT with legacy secret » : OFF). L'appli s'authentifie avec la
   clé publique *publishable*, qui n'est pas un JWT : avec la vérification
   activée, tous les appels seraient refusés. La fonction vérifie quand
   même la présence de cette clé publique.
4. Cliquer **Deploy**.
5. Vérifier que le secret `GROQ_API_KEY` existe toujours dans
   Edge Functions → Secrets.

## Déployer via la CLI Supabase (alternative)

```bash
supabase functions deploy assistant-ia --no-verify-jwt
```

Le fichier `supabase/config.toml` du dépôt déclare aussi
`verify_jwt = false` pour cette fonction.

## Tester

D'abord le point de terminaison seul (doit répondre vite, pas pendre) :

```bash
curl -m 15 -X POST "https://yookohpsfxdkltwvyrcm.supabase.co/functions/v1/assistant-ia" \
  -H "apikey: <clé publishable du projet, déjà dans le code de l'appli>" \
  -H "Content-Type: application/json" \
  -d '{"demande":"combien de tickets ouverts ?","batiments":[],"agents":[],"tickets":[]}'
```

Réponse attendue : un JSON `{"action":"reponse","message":"..."}` en
quelques secondes. Un GET doit répondre 405 immédiatement.

Puis dans l'appli, bouton flottant ✨ :

- « crée un ticket fuite d'eau au 3e étage de la Tour Horizon, priorité haute »
- « mets le ticket fuite d'eau en priorité critique et attribue-le à Lucas »
- « ferme le ticket fuite d'eau, c'est réparé »
- « combien de tickets ouverts ? » / « qui est en service ? »
- « ajoute un bâtiment Le Parc, 12 rue des Lilas, 5 étages »
- « crée un agent Karim Benali » (mot de passe temporaire affiché une fois)
- « supprime le bâtiment Le Parc » → confirmation demandée, rien n'est
  supprimé avant « Oui »
- Une demande floue (« crée un ticket ») doit poser une question sans rien
  créer.

## Limites connues

- Quota gratuit Groq : ~100 demandes/jour, 10/minute. Au-delà, l'appli
  affiche un message clair et tout reste faisable à la main.
- Sécurité au niveau actuel de l'appli : la fonction est appelable par
  quiconque connaît l'URL du projet et la clé publique (déjà dans le code
  public de l'appli). Le risque principal est l'épuisement du quota gratuit,
  pas l'accès aux données : la fonction ne lit ni n'écrit la base, elle
  renvoie seulement une action que l'appli exécute, et les identifiants
  inventés par l'IA sont rejetés en clarification. À durcir en même temps
  que Supabase Auth + RLS par rôle, avant de vrais clients.
- L'IA peut mal interpréter une demande claire mais fausse (mauvais
  bâtiment) : annulable à la main dans l'appli. Les suppressions, elles,
  exigent toujours une confirmation dans le chat.
- Agent créé par l'assistant : comme pour la création manuelle actuelle, le
  mot de passe (haché) n'est pas stocké côté serveur (`ayacleanStripAgentSecrets`),
  donc sa connexion ne survit pas à un rechargement complet des données
  depuis Supabase. À traiter avec le durcissement Auth.
