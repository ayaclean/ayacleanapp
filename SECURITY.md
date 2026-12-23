# Sécurité — AYA CLEAN Gestion

## État actuel : démo, pas production

Cette application est une **démo**. L'authentification se fait entièrement dans le
navigateur : les mots de passe de démo sont vérifiés contre des empreintes
SHA-256 salées (`crypto.subtle.digest`), mais **toute authentification côté
navigateur est contournable** par quelqu'un qui modifie son navigateur ou le
`localStorage`. Ce n'est pas une vraie sécurité.

Ce qui a été corrigé (décembre 2026) :

- Plus aucun mot de passe en clair dans `index.html` (agents de démo et comptes
  manager) : empreintes SHA-256 avec un sel par compte, dans les deux copies du
  code (version compilée et source JSX).
- Suppression de la source map embarquée en base64, qui contenait le code
  source d'origine, mots de passe inclus.
- Les mots de passe et empreintes des agents ne sont plus écrits dans le
  `localStorage` ni envoyés à Supabase (filtrés à l'écriture et à la lecture).
  Conséquence assumée en démo : un agent créé dans l'interface ne peut se
  reconnecter que pendant la session en cours ; seuls les comptes de démo
  retrouvent leur empreinte au rechargement.
- Réparation de la structure HTML : le script compilé dans le `<head>`
  n'était jamais fermé, tout le `<body>` était avalé comme texte de script.

## Synchronisation Supabase (décembre 2026)

L'appli est branchée par défaut sur le projet Supabase « ayaclean's Project »
(région eu-west-3, Paris) : les données (agents, bâtiments, tickets,
pointages) sont sauvegardées sur le serveur et se synchronisent
automatiquement entre appareils, en temps réel pour les tickets et les
pointages. La configuration par défaut (URL + clé publishable, publique par
conception) est dans le code ; l'écran de configuration permet toujours de la
surcharger. Le script `supabase/setup.sql` crée les colonnes manquantes,
active la RLS et le temps réel.

**Limite honnête** : l'authentification reste côté navigateur, donc l'appli
utilise le rôle `anon` et les politiques RLS actuelles autorisent ce rôle en
lecture/écriture sur les 4 tables. La synchronisation fonctionne, mais toute
personne connaissant l'URL du projet et la clé publishable (publique) peut
lire et modifier ces tables. La vraie sécurité viendra avec Supabase Auth et
des politiques RLS par rôle (point 4 et 5 ci-dessous), à faire avant de vrais
clients.

## Avant tout usage réel (vrais clients, vrais agents)

1. **Passer le dépôt GitHub en privé** (Settings → General → Danger Zone →
   Change repository visibility). À faire par le propriétaire du compte.
2. **Changer tous les mots de passe de démo** : ils ont été publiés en clair
   dans un dépôt public (et dans l'historique Git), ils doivent être considérés
   comme compromis et ne jamais être réutilisés ailleurs.
3. **Retirer les données de démo** (bâtiments, agents, tickets, contacts
   fictifs codés en dur) et ne pas les réinjecter dans la base de production.
4. **Brancher Supabase Auth** : créer les utilisateurs côté Supabase
   (e-mail + mot de passe gérés par Supabase), supprimer la vérification de
   mot de passe dans le navigateur, et ne garder dans le front que la clé
   `anon` publique. Ne jamais mettre la clé `service_role` dans le navigateur.
5. **Activer Row Level Security (RLS)** sur toutes les tables, avec des
   politiques par rôle. Exemple de départ (à adapter au schéma réel ; un
   profil `profiles` lie `auth.uid()` à un rôle `manager` ou `agent`) :

```sql
alter table public.buildings enable row level security;
alter table public.agents    enable row level security;
alter table public.tickets   enable row level security;
alter table public.checkins  enable row level security;

-- Lecture : tout utilisateur authentifié
create policy "lecture authentifiée" on public.buildings
  for select to authenticated using (true);
create policy "lecture authentifiée" on public.tickets
  for select to authenticated using (true);
create policy "lecture authentifiée" on public.checkins
  for select to authenticated using (true);

-- Agents : lecture pour les authentifiés, écriture réservée aux managers.
-- Ne jamais stocker de mot de passe dans cette table : Supabase Auth s'en charge.
create policy "lecture agents" on public.agents
  for select to authenticated using (true);
create policy "écriture agents manager" on public.agents
  for all to authenticated
  using (exists (select 1 from public.profiles p
                 where p.id = auth.uid() and p.role = 'manager'))
  with check (exists (select 1 from public.profiles p
                      where p.id = auth.uid() and p.role = 'manager'));

-- Tickets : un agent ne modifie que ses tickets, un manager tous.
create policy "maj tickets" on public.tickets
  for update to authenticated
  using (exists (select 1 from public.profiles p
                 where p.id = auth.uid()
                   and (p.role = 'manager' or p.agent_id = tickets."agentId")))
  with check (true);

-- Pointages : un agent ne crée que ses propres pointages.
create policy "création pointage" on public.checkins
  for insert to authenticated
  with check (exists (select 1 from public.profiles p
                      where p.id = auth.uid()
                        and (p.role = 'manager' or p.agent_id = checkins."agentId")));
```

6. **Ne pas persister de secrets dans le navigateur** : pas de mot de passe,
   pas de clé `service_role`, pas de configuration saisie à la main stockée en
   `localStorage` en production.
7. Penser RGPD : les données agents/clients (noms, téléphones, pointages,
   photos) sont des données personnelles ; prévoir hébergement UE, durées de
   conservation et information des personnes.

## Signaler un problème

Contacter le propriétaire du dépôt. Ne jamais publier de mot de passe, de clé
Supabase `service_role` ou de données clients dans une issue publique.
