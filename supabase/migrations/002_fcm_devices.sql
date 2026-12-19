-- Android FCM registrations, bound to the existing Twitch-cookie session user.
-- Registration tokens are encrypted with the existing ENCRYPTION_KEY; only
-- the SHA-256 digest is used for uniqueness. No direct client/RLS access.

create table if not exists public.fcm_devices (
  id uuid primary key default gen_random_uuid(),
  installation_id uuid not null unique,
  user_id uuid not null references public.users(id) on delete cascade,
  token_hash text,
  token_ciphertext text,
  platform text not null default 'android' check (platform = 'android'),
  app_version text,
  user_agent text,
  is_active boolean not null default true,
  last_success_at timestamptz,
  last_error_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (not is_active or (token_hash is not null and token_ciphertext is not null))
);

create unique index if not exists idx_fcm_devices_active_token_hash
  on public.fcm_devices(token_hash) where is_active = true and token_hash is not null;
create index if not exists idx_fcm_devices_user_active
  on public.fcm_devices(user_id) where is_active = true;

create trigger trg_fcm_devices_updated
  before update on public.fcm_devices
  for each row execute function public.set_updated_at();

alter table public.fcm_devices enable row level security;
-- Deliberately no policies: only the existing trusted Vercel service-role client
-- can read or mutate FCM registrations. Never send service-account credentials
-- or Supabase service-role keys to Android.
