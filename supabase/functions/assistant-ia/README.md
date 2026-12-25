# Assistant IA tickets — déploiement de l'Edge Function

L'assistant IA de l'appli Ayana Clean repose sur cette Edge Function Supabase
(`assistant-ia`). Elle appelle l'API Groq avec le secret `GROQ_API_KEY`
(déjà enregistré dans Edge Functions → Secrets le 25/12/2026) et renvoie à
l'appli une action structurée : créer un ticket, fermer un ticket, ou poser
une question de clarification. La clé Groq ne quitte jamais le serveur.

Modèle gratuit Groq : `openai/gpt-oss-120b` (les modèles Llama ne sont plus
sur le plan gratuit depuis août 2026). Quota gratuit au 25/12/2026 :
environ 100 demandes/jour, 10/minute, 8 000 tokens/minute, pour toute
l'organisation Groq.

## Déployer via le tableau de bord Supabase (recommandé, sans CLI)

1. Ouvrir le projet Supabase « ayaclean's Project » →
   **Edge Functions** → **Deploy a new function** (ou « Create function »).
2. Nom de la fonction : `assistant-ia` (exactement, avec le tiret).
3. Coller tout le contenu de `index.ts` (ce dossier) dans l'éditeur.
4. **Désactiver la vérification JWT** de la fonction
   (« Verify JWT » / « Enforce JWT verification » : OFF).
   L'appli s'authentifie avec la clé publique *publishable*, qui n'est pas
   un JWT : avec la vérification activée, tous les appels seraient refusés.
   La fonction vérifie quand même la présence de cette clé publique.
5. Cliquer **Deploy**.
6. Vérifier que le secret `GROQ_API_KEY` existe bien dans
   Edge Functions → Secrets (fait le 25/12/2026).

## Déployer via la CLI Supabase (alternative)

```bash
supabase functions deploy assistant-ia --no-verify-jwt
```

Le fichier `supabase/config.toml` du dépôt déclare aussi
`verify_jwt = false` pour cette fonction.

## Tester

Depuis l'appli (onglet Tickets, panneau « Assistant IA ») :

- « crée un ticket fuite d'eau au 3e étage de la Tour Horizon, priorité haute »
- « ferme le ticket fuite d'eau, c'est réparé »
- Une demande floue (« crée un ticket ») doit afficher une question de
  clarification sans rien créer.

Test direct (remplacer la clé publique par celle du projet, déjà présente
dans le code de l'appli — ce n'est pas un secret) :

```bash
curl -X POST "https://yookohpsfxdkltwvyrcm.supabase.co/functions/v1/assistant-ia" \
  -H "apikey: <clé publishable du projet>" \
  -H "Content-Type: application/json" \
  -d '{"demande":"crée un ticket fuite d eau au 3e étage","batiments":[{"id":"b2","name":"Tour Horizon"}],"agents":[],"ticketsOuverts":[]}'
```

Réponse attendue : un JSON `{"action":"creer","ticket":{...}}`.

## Limites connues

- Quota gratuit Groq : ~100 demandes/jour. Au-delà, l'appli affiche un
  message clair et les tickets restent créables à la main.
- Sécurité au niveau actuel de l'appli : la fonction est appelable par
  quiconque connaît l'URL du projet et la clé publique (déjà dans le code
  public de l'appli). Le risque principal est l'épuisement du quota gratuit,
  pas l'accès aux données : la fonction ne lit ni n'écrit la base, elle
  renvoie seulement une action que l'appli exécute. À durcir en même temps
  que Supabase Auth + RLS par rôle, avant de vrais clients.
