-- Ayana Clean — notifications push (Web Push / VAPID)
-- À exécuter une fois dans Supabase Dashboard > SQL Editor,
-- projet « ayaclean's Project », APRÈS le feu vert de Yassine.
-- Idempotent : peut être relancé sans casser les lignes existantes.
--
-- Ce que ça crée :
--   1. push_subscriptions : un abonnement par téléphone / navigateur abonné.
--   2. push_config        : clés VAPID + secret des déclencheurs, table
--      verrouillée (RLS activée, aucune politique : seul le rôle
--      service_role de l'Edge Function peut la lire).
--   3. Des déclencheurs sur tickets (création, fermeture) et checkins
--      (pointage) qui appellent l'Edge Function notifications-push via
--      pg_net, avec le secret partagé en en-tête.
--
-- ATTENTION SÉCURITÉ : même posture que supabase/setup.sql. L'authentification
-- de l'appli est encore côté navigateur, le rôle anon peut donc enregistrer
-- et supprimer des abonnements. Sans la clé privée VAPID (dans push_config,
-- inaccessible au rôle anon), personne ne peut envoyer de notification à
-- ces abonnements. À durcir avec Supabase Auth + RLS par rôle avant de
-- vrais clients (voir SECURITY.md).

-- 0. pg_net : appels HTTP depuis Postgres (extension standard Supabase)
create extension if not exists pg_net;

-- 1. Abonnements push (un par appareil)
create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  user_label text,
  user_role text,
  user_agent text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.push_subscriptions enable row level security;

drop policy if exists ayaclean_push_anon_insert on public.push_subscriptions;
drop policy if exists ayaclean_push_anon_update on public.push_subscriptions;
drop policy if exists ayaclean_push_anon_delete on public.push_subscriptions;
-- Pas de politique SELECT pour anon : l'appli n'a jamais besoin de relire
-- les abonnements, et leurs adresses restent ainsi non listables.
create policy ayaclean_push_anon_insert on public.push_subscriptions
  for insert to anon with check (true);
create policy ayaclean_push_anon_update on public.push_subscriptions
  for update to anon using (true) with check (true);
create policy ayaclean_push_anon_delete on public.push_subscriptions
  for delete to anon using (true);

-- 2. Configuration serveur (clés VAPID + secret des déclencheurs)
create table if not exists public.push_config (
  id integer primary key check (id = 1),
  vapid_public_key text,
  vapid_private_key text,
  webhook_secret text,
  created_at timestamptz not null default now()
);

alter table public.push_config enable row level security;
-- Aucune politique : anon et authenticated ne peuvent rien lire ni écrire.
-- Seul service_role (Edge Function) y accède, il contourne la RLS.

-- Ligne unique, avec un secret de déclencheur généré ici si absent.
-- Les clés VAPID seront générées et remplies par l'Edge Function au
-- premier appel de l'appli (action public-key).
insert into public.push_config (id, webhook_secret)
values (1, gen_random_uuid()::text || '.' || gen_random_uuid()::text)
on conflict (id) do update
  set webhook_secret = coalesce(public.push_config.webhook_secret, excluded.webhook_secret);

-- 3. Déclencheurs : tickets créés / fermés, pointages
create or replace function public.ayana_notify_push()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  secret text;
begin
  select webhook_secret into secret from public.push_config where id = 1;
  if secret is null then
    return null;
  end if;

  perform net.http_post(
    url := 'https://yookohpsfxdkltwvyrcm.supabase.co/functions/v1/notifications-push',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-notif-secret', secret
    ),
    body := jsonb_build_object(
      'type', TG_OP,
      'table', TG_TABLE_NAME,
      'record', to_jsonb(NEW),
      'old_record', case when TG_OP = 'UPDATE' then to_jsonb(OLD) else null end
    )
  );
  return null;
exception when others then
  -- Une notification ratée ne doit jamais bloquer un ticket ou un pointage.
  return null;
end;
$$;

drop trigger if exists ayana_notify_ticket_insert on public.tickets;
create trigger ayana_notify_ticket_insert
  after insert on public.tickets
  for each row execute function public.ayana_notify_push();

drop trigger if exists ayana_notify_ticket_update on public.tickets;
create trigger ayana_notify_ticket_update
  after update of status on public.tickets
  for each row
  when (NEW.status = 'Résolu' and OLD.status is distinct from 'Résolu')
  execute function public.ayana_notify_push();

drop trigger if exists ayana_notify_checkin_insert on public.checkins;
create trigger ayana_notify_checkin_insert
  after insert on public.checkins
  for each row execute function public.ayana_notify_push();
