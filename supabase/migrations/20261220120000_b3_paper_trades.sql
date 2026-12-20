-- Simulacoes paper da B3 por usuario, com vinculo ao sinal que as originou.
-- O painel B3 continua sem enviar ordens: a tabela guarda apenas o registro
-- local/paper e o sinal e marcado como consumido por uma funcao atomica.
create table if not exists public.b3_paper_trades (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  signal_id uuid references public.b3_signals(id) on delete set null,
  asset text not null check (asset in ('WIN', 'WDO')),
  symbol text not null check (symbol ~ '^(WIN|WDO)[A-Z][0-9]{2}$'),
  side text not null check (side in ('BUY', 'SELL')),
  entry_price numeric not null check (entry_price > 0),
  stop_loss numeric check (stop_loss is null or stop_loss > 0),
  take_profit numeric check (take_profit is null or take_profit > 0),
  confidence numeric not null check (confidence >= 0 and confidence <= 100),
  contracts integer not null check (contracts between 1 and 100),
  opened_at timestamptz not null default now(),
  signal_at timestamptz not null,
  closed_at timestamptz,
  exit_price numeric check (exit_price is null or exit_price > 0),
  result_points numeric,
  result_brl numeric,
  outcome text check (outcome is null or outcome in ('target', 'stop', 'manual')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (closed_at is null or exit_price is not null)
);

create index if not exists b3_paper_trades_user_opened_idx
  on public.b3_paper_trades (user_id, opened_at desc);

create unique index if not exists b3_paper_trades_user_signal_uidx
  on public.b3_paper_trades (user_id, signal_id)
  where signal_id is not null;

alter table public.b3_paper_trades enable row level security;

revoke all on table public.b3_paper_trades from public, anon, authenticated;
grant select, insert, update, delete on table public.b3_paper_trades to authenticated;
grant select, insert, update, delete on table public.b3_paper_trades to service_role;

drop policy if exists "Admins read b3 paper trades" on public.b3_paper_trades;
create policy "Admins read b3 paper trades"
  on public.b3_paper_trades
  for select
  to authenticated
  using (
    public.has_role(auth.uid(), 'admin')
    and (auth.jwt() ->> 'is_anonymous') is distinct from 'true'
    and user_id = auth.uid()
  );

drop policy if exists "Admins insert b3 paper trades" on public.b3_paper_trades;
create policy "Admins insert b3 paper trades"
  on public.b3_paper_trades
  for insert
  to authenticated
  with check (
    public.has_role(auth.uid(), 'admin')
    and (auth.jwt() ->> 'is_anonymous') is distinct from 'true'
    and user_id = auth.uid()
  );

drop policy if exists "Admins update b3 paper trades" on public.b3_paper_trades;
create policy "Admins update b3 paper trades"
  on public.b3_paper_trades
  for update
  to authenticated
  using (
    public.has_role(auth.uid(), 'admin')
    and (auth.jwt() ->> 'is_anonymous') is distinct from 'true'
    and user_id = auth.uid()
  )
  with check (
    public.has_role(auth.uid(), 'admin')
    and (auth.jwt() ->> 'is_anonymous') is distinct from 'true'
    and user_id = auth.uid()
  );

drop policy if exists "Admins delete b3 paper trades" on public.b3_paper_trades;
create policy "Admins delete b3 paper trades"
  on public.b3_paper_trades
  for delete
  to authenticated
  using (
    public.has_role(auth.uid(), 'admin')
    and (auth.jwt() ->> 'is_anonymous') is distinct from 'true'
    and user_id = auth.uid()
  );

drop policy if exists "Service role manages b3 paper trades" on public.b3_paper_trades;
create policy "Service role manages b3 paper trades"
  on public.b3_paper_trades
  for all
  to service_role
  using (true)
  with check (true);

create or replace function public.touch_b3_paper_trades_updated_at()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

revoke execute on function public.touch_b3_paper_trades_updated_at() from public, anon, authenticated;

drop trigger if exists b3_paper_trades_touch_updated_at on public.b3_paper_trades;
create trigger b3_paper_trades_touch_updated_at
  before update on public.b3_paper_trades
  for each row execute function public.touch_b3_paper_trades_updated_at();

-- Consome o sinal de forma atomica: so o primeiro "Simular entrada" vence.
-- A identidade vem exclusivamente do JWT (auth.uid), nunca do corpo da chamada.
create or replace function public.b3_claim_signal(p_signal_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_updated integer;
begin
  if auth.uid() is null or not public.has_role(auth.uid(), 'admin') then
    raise exception 'Acesso restrito a administradores' using errcode = '42501';
  end if;

  update public.b3_signals
     set executed = true
   where id = p_signal_id
     and executed = false;

  get diagnostics v_updated = row_count;
  return v_updated = 1;
end;
$$;

revoke all on function public.b3_claim_signal(uuid) from public, anon;
grant execute on function public.b3_claim_signal(uuid) to authenticated, service_role;

comment on table public.b3_paper_trades is
  'Simulacoes paper da B3 por usuario; nenhuma ordem real e enviada.';
comment on function public.b3_claim_signal(uuid) is
  'Marca um sinal B3 como executado (consumido por simulacao) de forma atomica.';
