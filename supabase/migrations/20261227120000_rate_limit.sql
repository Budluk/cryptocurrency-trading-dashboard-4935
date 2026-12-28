-- Rate limit distribuído entre isolates das Edge Functions.
--
-- Antes o limite vivia só na memória de cada isolate (cada instância tinha sua
-- própria contagem). Agora `consume_rate_limit` mantém um bucket por chave em
-- `public.rate_limit_buckets` e faz o incremento atômico (upsert com reset de
-- janela), então o limite é o mesmo para todas as instâncias.
--
-- A tabela não é exposta a clientes: RLS ligada, sem grants/policies para
-- `anon`/`authenticated`, e a função é SECURITY DEFINER executável apenas por
-- `service_role` (usada pelas edge functions com a chave de serviço). Se a
-- migration ainda não foi aplicada, as funções caem no fallback em memória.

begin;

create table if not exists public.rate_limit_buckets (
  bucket_key text primary key check (char_length(bucket_key) between 1 and 200),
  window_started_at timestamptz not null default now(),
  hits integer not null default 0,
  expires_at timestamptz not null
);

create index if not exists rate_limit_buckets_expires_at_idx
  on public.rate_limit_buckets (expires_at);

alter table public.rate_limit_buckets enable row level security;

revoke all on table public.rate_limit_buckets from public, anon, authenticated;

create or replace function public.consume_rate_limit(
  p_key text,
  p_window_ms integer,
  p_max integer
)
returns table (
  allowed boolean,
  remaining integer,
  reset_time bigint,
  total_requests integer
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_now timestamptz := now();
  v_window_ms integer := greatest(1, least(coalesce(p_window_ms, 60000), 600000));
  v_max integer := greatest(1, least(coalesce(p_max, 30), 100000));
  v_hits integer;
  v_reset timestamptz;
  v_total integer;
begin
  if p_key is null or char_length(p_key) = 0 or char_length(p_key) > 200 then
    raise exception 'invalid rate limit key';
  end if;

  -- Limpeza oportunista (1% das chamadas) para não acumular buckets expirados.
  if random() < 0.01 then
    delete from public.rate_limit_buckets where expires_at < v_now - interval '1 hour';
  end if;

  insert into public.rate_limit_buckets as b (bucket_key, window_started_at, hits, expires_at)
  values (p_key, v_now, 1, v_now + make_interval(secs => v_window_ms / 1000.0))
  on conflict (bucket_key) do update
    set hits = case when b.expires_at <= v_now then 1 else least(b.hits + 1, v_max + 1) end,
        window_started_at = case when b.expires_at <= v_now then v_now else b.window_started_at end,
        expires_at = case when b.expires_at <= v_now
          then v_now + make_interval(secs => v_window_ms / 1000.0)
          else b.expires_at end
  returning b.hits, b.expires_at into v_hits, v_reset;

  v_total := least(v_hits, v_max + 1);

  return query
    select
      v_hits <= v_max,
      greatest(v_max - v_total, 0),
      (extract(epoch from v_reset) * 1000)::bigint,
      v_total;
end;
$$;

revoke all on function public.consume_rate_limit(text, integer, integer) from public, anon, authenticated;
grant execute on function public.consume_rate_limit(text, integer, integer) to service_role;

commit;
