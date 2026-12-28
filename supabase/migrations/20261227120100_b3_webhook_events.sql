-- Auditoria dos alertas recebidos pelo webhook B3 (tradingview-webhook).
--
-- Registra resultado de cada chamada relevante (gravado, ignorado por
-- validação/duplicidade, rejeitado por assinatura/JSON/tamanho ou erro), sem
-- corpo, assinatura ou segredo. A Edge Function grava com a chave de serviço
-- em modo best-effort: se esta migration ainda não foi aplicada, o webhook
-- continua funcionando normalmente.
--
-- Leitura apenas para administradores (mesmo padrão de b3_signals/b3_ticks).

begin;

create table if not exists public.b3_webhook_events (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  outcome text not null check (outcome in ('recorded', 'ignored', 'rejected', 'error')),
  reason text check (reason is null or char_length(reason) <= 120),
  symbol text check (symbol is null or char_length(symbol) <= 24),
  side text check (side is null or side in ('BUY', 'SELL')),
  http_status integer not null check (http_status between 100 and 599),
  event_id uuid
);

create index if not exists b3_webhook_events_created_idx
  on public.b3_webhook_events (created_at desc);

alter table public.b3_webhook_events enable row level security;

revoke all on table public.b3_webhook_events from public, anon, authenticated;
grant select on table public.b3_webhook_events to authenticated;

drop policy if exists "Admins can read b3 webhook events" on public.b3_webhook_events;
create policy "Admins can read b3 webhook events" on public.b3_webhook_events
  for select to authenticated
  using (
    public.has_role(auth.uid(), 'admin'::public.app_role)
    and (auth.jwt() ->> 'is_anonymous') is distinct from 'true'
  );

commit;
