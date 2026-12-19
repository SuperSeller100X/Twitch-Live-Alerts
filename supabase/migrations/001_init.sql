-- Twitch Live Alerts — Initial schema
-- Run this in Supabase: SQL Editor → New query → paste → Run
-- The frontend never queries Supabase directly. All access goes through
-- server-side API routes / the worker using the service-role key.
-- Row Level Security is enabled with NO permissive policies, so the
-- anon/authenticated roles cannot read or write these tables at all.
-- The service-role key bypasses RLS (server-side only).

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- updated_at helper
-- ---------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- users
-- ---------------------------------------------------------------------------
create table public.users (
  id uuid primary key default gen_random_uuid(),
  twitch_id text unique not null,
  twitch_login text not null,
  display_name text,
  profile_image_url text,
  email text,
  -- Tokens are stored AES-256-GCM encrypted (see lib/crypto.js).
  -- Never expose these columns to the frontend.
  access_token_encrypted text,
  refresh_token_encrypted text,
  token_expires_at timestamptz,
  needs_reauth boolean not null default false,
  notifications_enabled boolean not null default true,
  last_twitch_check_at timestamptz,
  last_followed_sync_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index idx_users_twitch_login on public.users (twitch_login);

-- ---------------------------------------------------------------------------
-- sessions (httpOnly cookie sessions for the dashboard)
-- Only the SHA-256 hash of the session token is stored.
-- ---------------------------------------------------------------------------
create table public.sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users (id) on delete cascade,
  token_hash text unique not null,
  expires_at timestamptz not null,
  user_agent text,
  created_at timestamptz not null default now()
);

create index idx_sessions_user on public.sessions (user_id);
create index idx_sessions_expires on public.sessions (expires_at);

-- ---------------------------------------------------------------------------
-- followed_channels
-- ---------------------------------------------------------------------------
create table public.followed_channels (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users (id) on delete cascade,
  twitch_channel_id text not null,
  twitch_login text not null,
  display_name text,
  profile_image_url text,
  notifications_enabled boolean not null default true,
  is_live boolean not null default false,
  stream_id text,
  stream_title text,
  game_name text,
  game_id text,
  thumbnail_url text,
  viewer_count integer,
  started_at timestamptz,
  last_seen_live_at timestamptz,
  last_checked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, twitch_channel_id)
);

create index idx_followed_user on public.followed_channels (user_id);
create index idx_followed_user_live on public.followed_channels (user_id, is_live);
create index idx_followed_twitch_id on public.followed_channels (twitch_channel_id);

-- ---------------------------------------------------------------------------
-- push_subscriptions
-- ---------------------------------------------------------------------------
create table public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users (id) on delete cascade,
  endpoint text unique not null,
  p256dh text not null,
  auth text not null,
  user_agent text,
  is_active boolean not null default true,
  last_success_at timestamptz,
  last_error_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index idx_push_user_active on public.push_subscriptions (user_id) where is_active = true;

-- ---------------------------------------------------------------------------
-- notification_history
-- ---------------------------------------------------------------------------
create table public.notification_history (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users (id) on delete cascade,
  followed_channel_id uuid references public.followed_channels (id) on delete set null,
  twitch_channel_id text not null,
  stream_id text,
  title text not null,
  body text not null,
  url text,
  push_subscription_id uuid references public.push_subscriptions (id) on delete set null,
  status text not null default 'sent', -- sent | failed | expired
  error text,
  sent_at timestamptz not null default now()
);

create index idx_history_user_sent on public.notification_history (user_id, sent_at desc);
-- Deduplication guard: at most one 'sent' history row per user+stream.
-- The worker checks followed_channels.stream_id before notifying, and this
-- unique index is a second line of defence against double notifications.
create unique index idx_history_dedup
  on public.notification_history (user_id, stream_id)
  where stream_id is not null and status = 'sent';

-- ---------------------------------------------------------------------------
-- worker_heartbeat (dashboard shows "last successful Twitch check")
-- ---------------------------------------------------------------------------
create table public.worker_heartbeat (
  id int primary key check (id = 1),
  last_poll_at timestamptz,
  last_success_at timestamptz,
  last_error text,
  channels_checked integer not null default 0,
  live_count integer not null default 0,
  updated_at timestamptz not null default now()
);

insert into public.worker_heartbeat (id) values (1) on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- updated_at triggers
-- ---------------------------------------------------------------------------
create trigger trg_users_updated before update on public.users
  for each row execute function public.set_updated_at();
create trigger trg_followed_updated before update on public.followed_channels
  for each row execute function public.set_updated_at();
create trigger trg_push_updated before update on public.push_subscriptions
  for each row execute function public.set_updated_at();
create trigger trg_heartbeat_updated before update on public.worker_heartbeat
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Row Level Security: deny direct anon/authenticated access.
-- Server-side code uses the service-role key, which bypasses RLS.
-- ---------------------------------------------------------------------------
alter table public.users enable row level security;
alter table public.sessions enable row level security;
alter table public.followed_channels enable row level security;
alter table public.push_subscriptions enable row level security;
alter table public.notification_history enable row level security;
alter table public.worker_heartbeat enable row level security;

-- No CREATE POLICY statements on purpose: with RLS enabled and no policies,
-- the anon and authenticated roles have zero access. That is intentional —
-- the browser must never talk to Supabase directly.
