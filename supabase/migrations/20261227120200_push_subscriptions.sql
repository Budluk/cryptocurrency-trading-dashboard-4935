-- Web Push: inscrições de cada navegador para avisos de sinal B3 com o app fechado.
-- Nada aqui envia ordem nem substitui stops/limites avaliados no painel/cliente.
--
-- Segurança:
-- - RLS: cada usuário autenticado só lê/altera as próprias inscrições;
-- - o cadastro passa pela RPC `register_push_subscription`, que reatribui o
--   mesmo endpoint ao usuário atual (navegador compartilhado) sem permitir que
--   um usuário leia o endpoint de outro;
-- - o envio (edge function tradingview-webhook) usa service_role e só precisa
--   de select/delete;
-- - anon não tem privilégio nenhum.
-- Aplicar manualmente no SQL Editor do Supabase.

create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  endpoint text not null unique
    check (char_length(endpoint) between 12 and 2048 and endpoint like 'https://%'),
  p256dh text not null
    check (char_length(p256dh) between 80 and 120),
  auth text not null
    check (char_length(auth) between 16 and 40),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists push_subscriptions_user_id_idx
  on public.push_subscriptions (user_id);

alter table public.push_subscriptions enable row level security;

revoke all on table public.push_subscriptions from public, anon, authenticated;
grant select, insert, update, delete on table public.push_subscriptions to authenticated;
grant select, delete on table public.push_subscriptions to service_role;

drop policy if exists "Users read own push subscriptions" on public.push_subscriptions;
create policy "Users read own push subscriptions"
  on public.push_subscriptions for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Users insert own push subscriptions" on public.push_subscriptions;
create policy "Users insert own push subscriptions"
  on public.push_subscriptions for insert to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users update own push subscriptions" on public.push_subscriptions;
create policy "Users update own push subscriptions"
  on public.push_subscriptions for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users delete own push subscriptions" on public.push_subscriptions;
create policy "Users delete own push subscriptions"
  on public.push_subscriptions for delete to authenticated
  using ((select auth.uid()) = user_id);

create or replace function public.register_push_subscription(
  p_endpoint text,
  p_p256dh text,
  p_auth text
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if p_endpoint is null or char_length(p_endpoint) not between 12 and 2048 or p_endpoint not like 'https://%' then
    raise exception 'invalid push endpoint' using errcode = '22023';
  end if;
  if p_p256dh is null or char_length(p_p256dh) not between 80 and 120 then
    raise exception 'invalid push p256dh' using errcode = '22023';
  end if;
  if p_auth is null or char_length(p_auth) not between 16 and 40 then
    raise exception 'invalid push auth' using errcode = '22023';
  end if;

  -- O mesmo navegador pode ter sido usado por outra conta: o endpoint passa a
  -- pertencer a quem está cadastrando agora (evita avisos para o dono antigo).
  delete from public.push_subscriptions where endpoint = p_endpoint;
  insert into public.push_subscriptions (user_id, endpoint, p256dh, auth)
  values (v_uid, p_endpoint, p_p256dh, p_auth);
end;
$$;

revoke all on function public.register_push_subscription(text, text, text) from public, anon;
grant execute on function public.register_push_subscription(text, text, text) to authenticated;

create or replace function public.unregister_push_subscription(p_endpoint text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  delete from public.push_subscriptions
  where endpoint = p_endpoint and user_id = auth.uid();
end;
$$;

revoke all on function public.unregister_push_subscription(text) from public, anon;
grant execute on function public.unregister_push_subscription(text) to authenticated;
