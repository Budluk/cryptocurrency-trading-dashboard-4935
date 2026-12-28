-- =============================================
-- ORDENS REAIS B3 (WIN/WDO) - 27/12/2026
-- Estrutura para ordens reais com duas trilhas:
--   1) profitdll: o bridge local (tools/profit-rtd-bridge) envia a ordem pela
--      ProfitDLL, somente se B3_REAL_TRADING=true no bridge.env e com login,
--      licenca e roteamento ativos. Desligado por padrao.
--   2) manual: o app monta o ticket e o usuario envia no Profit Pro; aqui fica
--      so o registro da execucao e da saida.
--
-- Seguranca:
-- - Escrita somente pelas RPCs SECURITY DEFINER abaixo (admin autenticado, nao
--   anonimo, identidade apenas do JWT via auth.uid()).
-- - O bridge grava/le b3_real_orders e b3_bridge_status com service_role.
-- - Travas reaplicadas no servidor: 1 contrato, sem martingale, contrato
--   vigente, pregao aberto, stop e alvo obrigatorios do lado certo, stop <=
--   0,5% do preco, risco <= 0,5% do capital, perda diaria de 2%, pausa de 3h
--   apos 3 perdas seguidas, 1 ordem aberta por usuario e bridge pronto/fresco
--   para a trilha ProfitDLL.
-- - Nenhum segredo (chave, senha de login ou senha de roteamento) passa por
--   estas tabelas: eles ficam somente no bridge.env local.
-- Aplicar manualmente no SQL Editor do Supabase.
-- =============================================

create table if not exists public.b3_bridge_status (
  id smallint primary key default 1 check (id = 1),
  real_trading_enabled boolean not null default false,
  dll_loaded boolean not null default false,
  dll_connected boolean not null default false,
  broker_connected boolean not null default false,
  market_connected boolean not null default false,
  routing_activated boolean not null default false,
  message text check (message is null or char_length(message) <= 300),
  accounts jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now(),
  check (jsonb_typeof(accounts) = 'array')
);

create table if not exists public.b3_real_orders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  signal_id uuid references public.b3_signals(id) on delete set null,
  mode text not null check (mode in ('profitdll', 'manual')),
  asset text not null check (asset in ('WIN', 'WDO')),
  symbol text not null check (symbol ~ '^(WIN|WDO)[A-Z][0-9]{2}$'),
  side text not null check (side in ('BUY', 'SELL')),
  order_type text not null default 'LIMIT' check (order_type in ('MARKET', 'LIMIT')),
  contracts integer not null default 1 check (contracts = 1),
  entry_price numeric not null check (entry_price > 0),
  stop_loss numeric not null check (stop_loss > 0),
  take_profit numeric check (take_profit is null or take_profit > 0),
  risk_brl numeric check (risk_brl is null or risk_brl >= 0),
  capital_brl numeric check (capital_brl is null or capital_brl > 0),
  status text not null check (status in (
    'pending_send', 'sending', 'sent', 'partially_filled', 'filled',
    'cancel_pending', 'canceling', 'canceled', 'rejected', 'expired', 'failed',
    'manual_pending', 'open', 'closed'
  )),
  local_order_id bigint,
  cl_order_id text check (cl_order_id is null or char_length(cl_order_id) <= 64),
  filled_quantity integer not null default 0 check (filled_quantity >= 0 and filled_quantity <= contracts),
  avg_fill_price numeric check (avg_fill_price is null or avg_fill_price > 0),
  exit_price numeric check (exit_price is null or exit_price > 0),
  exit_at timestamptz,
  result_brl numeric,
  broker_message text check (broker_message is null or char_length(broker_message) <= 300),
  confirmed_by_user boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  sent_at timestamptz,
  filled_at timestamptz,
  closed_at timestamptz,
  check (left(symbol, 3) = asset),
  check (mode = 'manual' or status <> 'manual_pending'),
  check (mode = 'profitdll' or status not in ('pending_send', 'sending', 'sent', 'partially_filled', 'cancel_pending', 'canceling')),
  check (status <> 'manual_pending' or mode = 'manual'),
  check (status <> 'closed' or (exit_price is not null and closed_at is not null)),
  check (status <> 'open' or filled_quantity = 1)
);

create index if not exists b3_real_orders_user_created_idx
  on public.b3_real_orders (user_id, created_at desc);

create index if not exists b3_real_orders_asset_created_idx
  on public.b3_real_orders (asset, created_at desc);

create index if not exists b3_real_orders_queue_idx
  on public.b3_real_orders (status, created_at)
  where mode = 'profitdll' and status in ('pending_send', 'cancel_pending', 'canceling');

create unique index if not exists b3_real_orders_local_order_uidx
  on public.b3_real_orders (local_order_id)
  where local_order_id is not null;

alter table public.b3_bridge_status enable row level security;
alter table public.b3_real_orders enable row level security;

revoke all on table public.b3_bridge_status from public, anon, authenticated;
revoke all on table public.b3_real_orders from public, anon, authenticated;
grant select on table public.b3_bridge_status to authenticated;
grant select on table public.b3_real_orders to authenticated;
grant all on table public.b3_bridge_status to service_role;
grant all on table public.b3_real_orders to service_role;

drop policy if exists "Admins read b3 bridge status" on public.b3_bridge_status;
create policy "Admins read b3 bridge status"
  on public.b3_bridge_status
  for select
  to authenticated
  using (
    public.has_role(auth.uid(), 'admin')
    and (auth.jwt() ->> 'is_anonymous') is distinct from 'true'
  );

drop policy if exists "Service role manages b3 bridge status" on public.b3_bridge_status;
create policy "Service role manages b3 bridge status"
  on public.b3_bridge_status
  for all
  to service_role
  using (true)
  with check (true);

drop policy if exists "Admins read b3 real orders" on public.b3_real_orders;
create policy "Admins read b3 real orders"
  on public.b3_real_orders
  for select
  to authenticated
  using (
    public.has_role(auth.uid(), 'admin')
    and (auth.jwt() ->> 'is_anonymous') is distinct from 'true'
    and user_id = auth.uid()
  );

drop policy if exists "Service role manages b3 real orders" on public.b3_real_orders;
create policy "Service role manages b3 real orders"
  on public.b3_real_orders
  for all
  to service_role
  using (true)
  with check (true);

create or replace function public.touch_b3_real_orders_updated_at()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

revoke execute on function public.touch_b3_real_orders_updated_at() from public, anon, authenticated;

drop trigger if exists b3_real_orders_touch_updated_at on public.b3_real_orders;
create trigger b3_real_orders_touch_updated_at
  before insert or update on public.b3_real_orders
  for each row execute function public.touch_b3_real_orders_updated_at();

drop trigger if exists b3_bridge_status_touch_updated_at on public.b3_bridge_status;
create trigger b3_bridge_status_touch_updated_at
  before insert or update on public.b3_bridge_status
  for each row execute function public.touch_b3_real_orders_updated_at();

-- =============================================
-- RPCs (admin, nao anonimo, identidade pelo JWT)
-- =============================================

create or replace function public.b3_real_order_admin_guard()
returns uuid
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null
     or not public.has_role(v_uid, 'admin')
     or coalesce(auth.jwt() ->> 'is_anonymous', 'false') = 'true' then
    raise exception 'Acesso restrito a administradores' using errcode = '42501';
  end if;
  return v_uid;
end;
$$;

revoke all on function public.b3_real_order_admin_guard() from public, anon, authenticated;

create or replace function public.b3_create_real_order(
  p_mode text,
  p_asset text,
  p_symbol text,
  p_side text,
  p_order_type text,
  p_entry_price numeric,
  p_stop_loss numeric,
  p_take_profit numeric,
  p_capital numeric,
  p_signal_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid;
  v_mode text := lower(trim(coalesce(p_mode, '')));
  v_asset text := upper(trim(coalesce(p_asset, '')));
  v_symbol text := upper(trim(coalesce(p_symbol, '')));
  v_side text := upper(trim(coalesce(p_side, '')));
  v_type text := upper(trim(coalesce(p_order_type, 'LIMIT')));
  v_capital numeric := p_capital;
  v_pv numeric;
  v_dist numeric;
  v_stop_pct numeric;
  v_risk numeric;
  v_now_brt timestamp := (now() at time zone 'America/Sao_Paulo');
  v_day text := to_char((now() at time zone 'America/Sao_Paulo'), 'YYYY-MM-DD');
  v_min integer := extract(hour from (now() at time zone 'America/Sao_Paulo')) * 60
    + extract(minute from (now() at time zone 'America/Sao_Paulo'));
  v_open integer;
  v_daily numeric;
  v_streak integer;
  v_last_loss_at timestamptz;
  v_bridge public.b3_bridge_status;
  v_row public.b3_real_orders;
begin
  v_uid := public.b3_real_order_admin_guard();

  if v_mode not in ('profitdll', 'manual') then
    raise exception 'Modo de ordem invalido (use profitdll ou manual).';
  end if;
  if v_asset not in ('WIN', 'WDO') then
    raise exception 'Ativo B3 invalido (use WIN ou WDO).';
  end if;
  if v_side not in ('BUY', 'SELL') then
    raise exception 'Lado invalido (use BUY ou SELL).';
  end if;
  if v_type not in ('LIMIT', 'MARKET') then
    raise exception 'Tipo de ordem invalido (use LIMIT ou MARKET).';
  end if;
  if v_type = 'MARKET' and v_mode <> 'profitdll' then
    raise exception 'No fluxo assistido manual use ordem limitada (LIMIT).';
  end if;
  if v_symbol !~ '^(WIN|WDO)[A-Z][0-9]{2}$' or left(v_symbol, 3) <> v_asset then
    raise exception 'Simbolo % fora do padrao do ativo %.', v_symbol, v_asset;
  end if;
  if p_entry_price is null or p_entry_price <= 0 or p_stop_loss is null or p_stop_loss <= 0 then
    raise exception 'Entrada e stop sao obrigatorios e devem ser maiores que zero.';
  end if;
  if p_take_profit is not null and p_take_profit <= 0 then
    raise exception 'Alvo invalido.';
  end if;
  if p_signal_id is not null and not exists (select 1 from public.b3_signals s where s.id = p_signal_id) then
    raise exception 'Sinal informado nao existe.';
  end if;

  -- Contrato vigente na agenda oficial (b3_contracts).
  if not exists (
    select 1 from public.b3_contracts c
     where c.symbol = v_symbol
       and c.ativo
       and v_day::date between c.valid_from and c.expires_at
  ) then
    raise exception 'O contrato % nao e o contrato vigente.', v_symbol;
  end if;

  -- Pregao aberto (dias uteis, feriados B3, 09:00-17:50 BRT).
  if extract(isodow from v_now_brt) > 5
     or v_day = any (array[
       '2026-01-01','2026-02-16','2026-02-17','2026-04-03','2026-04-21','2026-05-01',
       '2026-06-04','2026-09-07','2026-10-12','2026-11-02','2026-11-20','2026-12-24',
       '2026-12-25','2026-12-31',
       '2027-01-01','2027-02-08','2027-02-09','2027-03-26','2027-04-21','2027-05-01',
       '2027-05-27','2027-09-07','2027-10-12','2027-11-02','2027-11-15','2027-11-20',
       '2027-12-24','2027-12-25','2027-12-31',
       '2028-01-01','2028-02-28','2028-02-29','2028-04-14','2028-04-21','2028-05-01',
       '2028-06-15','2028-09-07','2028-10-12','2028-11-02','2028-11-15','2028-11-20',
       '2028-12-24','2028-12-25','2028-12-31',
       '2029-01-01','2029-02-12','2029-02-13','2029-03-30','2029-04-21','2029-05-01',
       '2029-05-31','2029-09-07','2029-10-12','2029-11-02','2029-11-15','2029-11-20',
       '2029-12-24','2029-12-25','2029-12-31'
     ])
     or v_min < (case when v_day = any (array['2026-02-18','2027-02-10','2028-03-01','2029-02-14']) then 780 else 540 end)
     or v_min > 1070 then
    raise exception 'Pregao fechado (09:00-17:50 BRT em dias uteis): ordens reais nao sao aceitas agora.';
  end if;

  -- Alinhamento ao tick e valor do ponto.
  if v_asset = 'WIN' then
    v_pv := 0.2;
    if mod(p_entry_price, 5) <> 0
       or mod(p_stop_loss, 5) <> 0
       or (p_take_profit is not null and mod(p_take_profit, 5) <> 0) then
      raise exception 'Precos do WIN devem ser multiplos de 5 pontos.';
    end if;
  else
    v_pv := 10;
    if mod(p_entry_price * 2, 1) <> 0
       or mod(p_stop_loss * 2, 1) <> 0
       or (p_take_profit is not null and mod(p_take_profit * 2, 1) <> 0) then
      raise exception 'Precos do WDO devem ser multiplos de 0,5 ponto.';
    end if;
  end if;

  -- Stop obrigatorio do lado certo; alvo opcional do lado certo.
  if v_side = 'BUY' and not (p_stop_loss < p_entry_price) then
    raise exception 'No BUY o stop precisa ficar abaixo da entrada.';
  end if;
  if v_side = 'SELL' and not (p_stop_loss > p_entry_price) then
    raise exception 'No SELL o stop precisa ficar acima da entrada.';
  end if;
  if p_take_profit is not null then
    if (v_side = 'BUY' and p_take_profit <= p_entry_price)
       or (v_side = 'SELL' and p_take_profit >= p_entry_price) then
      raise exception 'O alvo precisa ficar do lado lucrativo da entrada.';
    end if;
  end if;

  v_dist := abs(p_entry_price - p_stop_loss);
  v_stop_pct := v_dist / p_entry_price;
  if v_stop_pct > 0.005 then
    raise exception 'Stop acima de 0,5%% do preco (%). Reduza a distancia do stop.',
      round(v_stop_pct * 100, 3)::text || '%';
  end if;

  if v_capital is null or v_capital < 100 or v_capital > 10000000 then
    raise exception 'Capital informado fora da faixa permitida (R$ 100 a R$ 10.000.000).';
  end if;

  v_risk := v_dist * v_pv; -- 1 contrato, sem martingale
  if v_risk > round(v_capital * 0.005, 2) + 0.000001 then
    raise exception 'Risco de R$ % por contrato excede 0,5%% do capital (R$ %). Aproxime o stop ou aumente o capital.',
      round(v_risk, 2), round(v_capital * 0.005, 2);
  end if;

  -- Serializa criacoes do mesmo usuario para as travas de limite nao correrem juntas.
  perform pg_advisory_xact_lock(hashtext('b3_real_order:' || v_uid::text));

  select count(*) into v_open
    from public.b3_real_orders o
   where o.user_id = v_uid
     and o.status in (
       'pending_send', 'sending', 'sent', 'partially_filled', 'filled',
       'cancel_pending', 'canceling', 'manual_pending', 'open'
     );
  if v_open > 0 then
    raise exception 'Ja existe ordem real aberta na sua conta. Encerre ou cancele antes de abrir outra (1 contrato por vez).';
  end if;

  -- Perda diaria realizada (fechamentos de hoje, BRT): limite de 2% do capital.
  select coalesce(sum(o.result_brl), 0) into v_daily
    from public.b3_real_orders o
   where o.user_id = v_uid
     and o.result_brl is not null
     and o.closed_at is not null
     and (o.closed_at at time zone 'America/Sao_Paulo')::date = v_day::date;
  if v_daily <= -(v_capital * 0.02) then
    raise exception 'Limite de perda diaria de 2%% do capital atingido (R$ %). Ordens reais bloqueadas ate o proximo dia.',
      round(v_daily, 2);
  end if;

  -- Kill switch: pausa de 3h apos 3 perdas seguidas.
  select count(*), max(closed_at) into v_streak, v_last_loss_at
    from (
      select o.result_brl, o.closed_at
        from public.b3_real_orders o
       where o.user_id = v_uid
         and o.result_brl is not null
         and o.closed_at is not null
       order by o.closed_at desc
       limit 3
    ) recent
   where recent.result_brl < 0;
  if v_streak >= 3 and v_last_loss_at is not null
     and now() < v_last_loss_at + interval '3 hours' then
    raise exception 'Kill switch: 3 perdas seguidas. Pausa de 3h apos a ultima perda (ate % BRT).',
      to_char((v_last_loss_at at time zone 'America/Sao_Paulo') + interval '3 hours', 'DD/MM HH24:MI');
  end if;

  -- Trilha ProfitDLL: exige bridge vivo, flag ligada e roteamento ativo.
  if v_mode = 'profitdll' then
    select * into v_bridge from public.b3_bridge_status where id = 1;
    if v_bridge.id is null or not v_bridge.real_trading_enabled then
      raise exception 'Ordens reais via ProfitDLL estao desligadas no bridge local (defina B3_REAL_TRADING=true no bridge.env). Use o fluxo assistido manual.';
    end if;
    if v_bridge.updated_at < now() - interval '60 seconds' then
      raise exception 'Bridge local sem heartbeat recente. Inicie o bridge (tools\profit-rtd-bridge\run.cmd) com a ProfitDLL configurada.';
    end if;
    if not (v_bridge.dll_loaded and v_bridge.dll_connected and v_bridge.routing_activated and v_bridge.broker_connected) then
      raise exception 'ProfitDLL sem roteamento ativo no bridge (%).', coalesce(v_bridge.message, 'verifique login, licenca e senha de roteamento');
    end if;
  end if;

  insert into public.b3_real_orders (
    user_id, signal_id, mode, asset, symbol, side, order_type, contracts,
    entry_price, stop_loss, take_profit, risk_brl, capital_brl, status, confirmed_by_user
  ) values (
    v_uid, p_signal_id, v_mode, v_asset, v_symbol, v_side, v_type, 1,
    p_entry_price, p_stop_loss, p_take_profit, round(v_risk, 2), v_capital,
    case when v_mode = 'profitdll' then 'pending_send' else 'manual_pending' end,
    true
  ) returning * into v_row;

  return to_jsonb(v_row);
end;
$$;

revoke all on function public.b3_create_real_order(text, text, text, text, text, numeric, numeric, numeric, numeric, uuid) from public, anon;
grant execute on function public.b3_create_real_order(text, text, text, text, text, numeric, numeric, numeric, numeric, uuid) to authenticated, service_role;

create or replace function public.b3_cancel_real_order(p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid;
  v_row public.b3_real_orders;
begin
  v_uid := public.b3_real_order_admin_guard();
  perform pg_advisory_xact_lock(hashtext('b3_real_order:' || v_uid::text));

  select * into v_row
    from public.b3_real_orders o
   where o.id = p_order_id and o.user_id = v_uid
   for update;
  if not found then
    raise exception 'Ordem real nao encontrada.';
  end if;

  if v_row.mode = 'manual' and v_row.status = 'manual_pending' then
    update public.b3_real_orders
       set status = 'canceled',
           broker_message = 'Cancelada pelo usuario antes de enviar no Profit Pro'
     where id = v_row.id
     returning * into v_row;
  elsif v_row.mode = 'profitdll' and v_row.status = 'pending_send' then
    update public.b3_real_orders
       set status = 'canceled',
           broker_message = 'Cancelada pelo usuario antes do envio pelo bridge'
     where id = v_row.id
     returning * into v_row;
  elsif v_row.mode = 'profitdll' and v_row.status = 'sending' then
    raise exception 'Ordem em envio pelo bridge agora. Aguarde alguns instantes e tente cancelar novamente.';
  elsif v_row.mode = 'profitdll' and v_row.status in ('sent', 'partially_filled') then
    update public.b3_real_orders
       set status = 'cancel_pending',
           broker_message = 'Cancelamento solicitado ao bridge'
     where id = v_row.id
     returning * into v_row;
  elsif v_row.mode = 'profitdll' and v_row.status in ('cancel_pending', 'canceling') then
    -- Idempotente: o cancelamento ja esta em andamento.
    null;
  elsif v_row.status = 'open' then
    raise exception 'Posicao aberta: registre a saida em vez de cancelar.';
  else
    raise exception 'Ordem ja encerrada (status %).', v_row.status;
  end if;

  return to_jsonb(v_row);
end;
$$;

revoke all on function public.b3_cancel_real_order(uuid) from public, anon;
grant execute on function public.b3_cancel_real_order(uuid) to authenticated, service_role;

create or replace function public.b3_register_manual_fill(p_order_id uuid, p_fill_price numeric)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid;
  v_row public.b3_real_orders;
begin
  v_uid := public.b3_real_order_admin_guard();
  if p_fill_price is null or p_fill_price <= 0 then
    raise exception 'Preco de execucao invalido.';
  end if;

  select * into v_row
    from public.b3_real_orders o
   where o.id = p_order_id and o.user_id = v_uid
   for update;
  if not found then
    raise exception 'Ordem real nao encontrada.';
  end if;
  if v_row.mode <> 'manual' then
    raise exception 'Somente ordens do fluxo assistido manual aceitam registro de execucao.';
  end if;
  if v_row.status <> 'manual_pending' then
    raise exception 'Ordem nao esta aguardando execucao (status %).', v_row.status;
  end if;
  if v_row.asset = 'WIN' and mod(p_fill_price, 5) <> 0 then
    raise exception 'Preco de execucao do WIN deve ser multiplo de 5 pontos.';
  end if;
  if v_row.asset = 'WDO' and mod(p_fill_price * 2, 1) <> 0 then
    raise exception 'Preco de execucao do WDO deve ser multiplo de 0,5 ponto.';
  end if;

  update public.b3_real_orders
     set status = 'open',
         filled_quantity = 1,
         avg_fill_price = p_fill_price,
         filled_at = now(),
         broker_message = 'Execucao registrada manualmente pelo usuario'
   where id = v_row.id
   returning * into v_row;

  return to_jsonb(v_row);
end;
$$;

revoke all on function public.b3_register_manual_fill(uuid, numeric) from public, anon;
grant execute on function public.b3_register_manual_fill(uuid, numeric) to authenticated, service_role;

create or replace function public.b3_close_real_order(p_order_id uuid, p_exit_price numeric)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid;
  v_row public.b3_real_orders;
  v_basis numeric;
  v_pv numeric;
  v_points numeric;
  v_result numeric;
begin
  v_uid := public.b3_real_order_admin_guard();
  if p_exit_price is null or p_exit_price <= 0 then
    raise exception 'Preco de saida invalido.';
  end if;

  select * into v_row
    from public.b3_real_orders o
   where o.id = p_order_id and o.user_id = v_uid
   for update;
  if not found then
    raise exception 'Ordem real nao encontrada.';
  end if;
  if v_row.status not in ('open', 'filled') then
    raise exception 'Ordem nao esta aberta/preenchida para encerrar (status %).', v_row.status;
  end if;
  if v_row.asset = 'WIN' and mod(p_exit_price, 5) <> 0 then
    raise exception 'Preco de saida do WIN deve ser multiplo de 5 pontos.';
  end if;
  if v_row.asset = 'WDO' and mod(p_exit_price * 2, 1) <> 0 then
    raise exception 'Preco de saida do WDO deve ser multiplo de 0,5 ponto.';
  end if;

  v_basis := coalesce(v_row.avg_fill_price, v_row.entry_price);
  v_pv := case when v_row.asset = 'WIN' then 0.2 else 10 end;
  v_points := (p_exit_price - v_basis) * case when v_row.side = 'BUY' then 1 else -1 end;
  -- Resultado bruto de referencia (sem emolumentos/IR), usado tambem no limite diario.
  v_result := round(v_points * v_pv * v_row.contracts, 2);

  update public.b3_real_orders
     set status = 'closed',
         exit_price = p_exit_price,
         exit_at = now(),
         closed_at = now(),
         result_brl = v_result,
         broker_message = coalesce(v_row.broker_message, 'Saida registrada pelo usuario')
   where id = v_row.id
   returning * into v_row;

  return to_jsonb(v_row);
end;
$$;

revoke all on function public.b3_close_real_order(uuid, numeric) from public, anon;
grant execute on function public.b3_close_real_order(uuid, numeric) to authenticated, service_role;

comment on table public.b3_real_orders is
  'Ordens reais B3 (profitdll com opt-in no bridge local ou registro manual assistido). Escrita somente por RPCs admin; nenhum segredo aqui.';
comment on table public.b3_bridge_status is
  'Heartbeat e estado da ProfitDLL no bridge local (sem segredos). Leitura admin; escrita service_role.';
comment on function public.b3_create_real_order(text, text, text, text, text, numeric, numeric, numeric, numeric, uuid) is
  'Cria ordem real B3 confirmada, reaplicando todas as travas de risco e de bridge no servidor.';
comment on function public.b3_cancel_real_order(uuid) is
  'Cancela ordem manual pendente ou solicita cancelamento ao bridge (ProfitDLL).';
comment on function public.b3_register_manual_fill(uuid, numeric) is
  'Registra a execucao informada pelo usuario de um ticket manual.';
comment on function public.b3_close_real_order(uuid, numeric) is
  'Registra a saida de uma posicao real (manual ou ProfitDLL) e calcula o resultado bruto.';
