-- Credenciais de exchange cadastradas pelo administrador na tela de APIs.
-- O conteudo (chave, segredo e passphrase) e cifrado em AES-GCM pela edge
-- function bybit-trading e gravado apenas como ciphertext; a tabela nao tem
-- acesso para anon/authenticated (somente service_role le e grava).
create table if not exists public.exchange_credentials (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  exchange text not null check (exchange ~ '^[A-Z][A-Z0-9_]{1,19}$'),
  key_hint text not null default '',
  payload_encrypted text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, exchange)
);

alter table public.exchange_credentials enable row level security;

revoke all on table public.exchange_credentials from public, anon, authenticated;
grant select, insert, update, delete on table public.exchange_credentials to service_role;

create policy "Service role manages exchange credentials"
  on public.exchange_credentials
  for all
  to service_role
  using (true)
  with check (true);

create or replace function public.touch_exchange_credentials_updated_at()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

revoke execute on function public.touch_exchange_credentials_updated_at() from public, anon, authenticated;

drop trigger if exists exchange_credentials_touch_updated_at on public.exchange_credentials;
create trigger exchange_credentials_touch_updated_at
  before update on public.exchange_credentials
  for each row execute function public.touch_exchange_credentials_updated_at();

comment on table public.exchange_credentials is
  'APIs de corretoras por usuario; ciphertext AES-GCM gravado pela edge function bybit-trading (service_role).';
