-- =============================================
-- COTACOES E CANDLES DO PROFIT PRO (RTD LOCAL) - 21/12/2026
-- O bridge local (tools/profit-rtd-bridge) roda na maquina do usuario com o
-- Profit Pro aberto, le ULT/ABE/MAX/MIN/FEC/VAR/HOR etc. via RTD e grava aqui
-- usando a chave service_role. O painel apenas le os dados para exibir cotacao
-- e grafico; nada aqui envia ordem.
-- Leitura restrita a administradores autenticados (mesmo padrao de b3_ticks).
-- =============================================

create table if not exists public.b3_quotes (
  symbol text primary key check (symbol ~ '^(WIN|WDO)[A-Z][0-9]{2}$'),
  asset text not null check (asset in ('WIN', 'WDO')),
  price numeric not null check (price > 0),
  open numeric check (open is null or open > 0),
  high numeric check (high is null or high > 0),
  low numeric check (low is null or low > 0),
  prev_close numeric check (prev_close is null or prev_close > 0),
  bid numeric,
  ask numeric,
  variation_pct numeric,
  trades bigint,
  quote_time timestamptz,
  source text not null default 'profit-rtd',
  updated_at timestamptz not null default now()
);

create table if not exists public.b3_candles_1m (
  symbol text not null check (symbol ~ '^(WIN|WDO)[A-Z][0-9]{2}$'),
  asset text not null check (asset in ('WIN', 'WDO')),
  bucket_start timestamptz not null,
  open numeric not null check (open > 0),
  high numeric not null check (high > 0),
  low numeric not null check (low > 0),
  close numeric not null check (close > 0),
  trades bigint,
  source text not null default 'profit-rtd',
  updated_at timestamptz not null default now(),
  primary key (symbol, bucket_start),
  check (high >= low and high >= open and high >= close and low <= open and low <= close)
);

create index if not exists b3_candles_1m_asset_bucket_idx
  on public.b3_candles_1m (asset, bucket_start desc);

alter table public.b3_quotes enable row level security;
alter table public.b3_candles_1m enable row level security;

revoke all on table public.b3_quotes from public, anon, authenticated;
revoke all on table public.b3_candles_1m from public, anon, authenticated;
grant select on table public.b3_quotes to authenticated;
grant select on table public.b3_candles_1m to authenticated;
grant all on table public.b3_quotes to service_role;
grant all on table public.b3_candles_1m to service_role;

drop policy if exists "Admins read b3 quotes" on public.b3_quotes;
create policy "Admins read b3 quotes"
  on public.b3_quotes
  for select
  to authenticated
  using (
    public.has_role(auth.uid(), 'admin')
    and (auth.jwt() ->> 'is_anonymous') is distinct from 'true'
  );

drop policy if exists "Service role manages b3 quotes" on public.b3_quotes;
create policy "Service role manages b3 quotes"
  on public.b3_quotes
  for all
  to service_role
  using (true)
  with check (true);

drop policy if exists "Admins read b3 candles" on public.b3_candles_1m;
create policy "Admins read b3 candles"
  on public.b3_candles_1m
  for select
  to authenticated
  using (
    public.has_role(auth.uid(), 'admin')
    and (auth.jwt() ->> 'is_anonymous') is distinct from 'true'
  );

drop policy if exists "Service role manages b3 candles" on public.b3_candles_1m;
create policy "Service role manages b3 candles"
  on public.b3_candles_1m
  for all
  to service_role
  using (true)
  with check (true);

create or replace function public.touch_b3_market_data_updated_at()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

revoke execute on function public.touch_b3_market_data_updated_at() from public, anon, authenticated;

drop trigger if exists b3_quotes_touch_updated_at on public.b3_quotes;
create trigger b3_quotes_touch_updated_at
  before insert or update on public.b3_quotes
  for each row execute function public.touch_b3_market_data_updated_at();

drop trigger if exists b3_candles_1m_touch_updated_at on public.b3_candles_1m;
create trigger b3_candles_1m_touch_updated_at
  before insert or update on public.b3_candles_1m
  for each row execute function public.touch_b3_market_data_updated_at();

comment on table public.b3_quotes is
  'Ultima cotacao de WIN/WDO lida do Profit Pro via RTD pelo bridge local; exibicao apenas, sem ordem.';
comment on table public.b3_candles_1m is
  'Candles de 1 minuto de WIN/WDO agregados pelo bridge local a partir do RTD do Profit Pro; exibicao apenas, sem ordem.';
