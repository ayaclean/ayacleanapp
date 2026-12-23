-- Aya Clean — branchement Supabase (sauvegarde + synchronisation entre appareils)
-- À exécuter une fois dans Supabase Dashboard > SQL Editor, projet ayaclean's Project.
-- Idempotent : peut être relancé sans casser les lignes existantes.
--
-- ATTENTION SÉCURITÉ : l'authentification de l'appli est encore côté navigateur
-- (pas Supabase Auth). Les politiques ci-dessous donnent donc au rôle anon
-- (clé publishable, publique) accès en lecture/écriture aux 4 tables.
-- C'est nécessaire pour la synchronisation en l'état, mais ce n'est PAS une
-- vraie sécurité : avant de vrais clients, passer à Supabase Auth et
-- remplacer ces politiques par des règles par rôle (voir SECURITY.md).

-- 1. Colonnes attendues par l'appli (ajout seulement si manquantes)
alter table public.agents    add column if not exists id text;
alter table public.agents    add column if not exists name text;
alter table public.agents    add column if not exists email text;
alter table public.agents    add column if not exists phone text;
alter table public.agents    add column if not exists status text;
alter table public.agents    add column if not exists rating numeric;
alter table public.agents    add column if not exists "avatarColor" text;

alter table public.buildings add column if not exists id text;
alter table public.buildings add column if not exists name text;
alter table public.buildings add column if not exists address text;
alter table public.buildings add column if not exists floors integer;
alter table public.buildings add column if not exists client text;
alter table public.buildings add column if not exists contact text;
alter table public.buildings add column if not exists "imageColor" text;

alter table public.tickets   add column if not exists id text;
alter table public.tickets   add column if not exists title text;
alter table public.tickets   add column if not exists "buildingId" text;
alter table public.tickets   add column if not exists floor text;
alter table public.tickets   add column if not exists category text;
alter table public.tickets   add column if not exists priority text;
alter table public.tickets   add column if not exists status text;
alter table public.tickets   add column if not exists description text;
alter table public.tickets   add column if not exists "agentId" text;
alter table public.tickets   add column if not exists "createdAt" text;
alter table public.tickets   add column if not exists "photoBefore" text;
alter table public.tickets   add column if not exists "photoAfter" text;
alter table public.tickets   add column if not exists updates jsonb default '[]'::jsonb;

alter table public.checkins  add column if not exists id text;
alter table public.checkins  add column if not exists "agentId" text;
alter table public.checkins  add column if not exists "buildingId" text;
alter table public.checkins  add column if not exists type text;
alter table public.checkins  add column if not exists timestamp text;
alter table public.checkins  add column if not exists method text;

-- 2. RLS activée + politiques explicites pour le rôle anon
alter table public.agents    enable row level security;
alter table public.buildings enable row level security;
alter table public.tickets   enable row level security;
alter table public.checkins  enable row level security;

do $$
declare t text;
begin
  foreach t in array array['agents','buildings','tickets','checkins'] loop
    execute format('drop policy if exists ayaclean_anon_select on public.%I', t);
    execute format('drop policy if exists ayaclean_anon_insert on public.%I', t);
    execute format('drop policy if exists ayaclean_anon_update on public.%I', t);
    execute format('drop policy if exists ayaclean_anon_delete on public.%I', t);
    execute format('create policy ayaclean_anon_select on public.%I for select to anon using (true)', t);
    execute format('create policy ayaclean_anon_insert on public.%I for insert to anon with check (true)', t);
    execute format('create policy ayaclean_anon_update on public.%I for update to anon using (true) with check (true)', t);
    execute format('create policy ayaclean_anon_delete on public.%I for delete to anon using (true)', t);
  end loop;
end $$;

-- 3. Temps réel sur tickets et checkins (mise à jour auto entre appareils)
do $$
begin
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'tickets') then
    alter publication supabase_realtime add table public.tickets;
  end if;
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'checkins') then
    alter publication supabase_realtime add table public.checkins;
  end if;
end $$;
