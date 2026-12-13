-- Endurecimento pos-desativacao do login anonimo (13/12/2026).
-- O provider "Anonymous Sign-Ins" foi desligado no Supabase, portanto nenhuma
-- funcao do schema public precisa ser executavel por anon.
--
-- Funcoes de trigger nao precisam de EXECUTE de cliente: revogar reduz a
-- superficie exposta pelo PostgREST sem afetar os triggers.
-- As funcoes usadas pelo app autenticado (demo_*, has_role e helpers) sao
-- re-concedidas explicitamente a authenticated/service_role.

begin;

revoke execute on function
  public.update_updated_at_column(),
  public.handle_new_user(),
  public.handle_updated_at(),
  public.update_real_accounts_updated_at(),
  public.update_demo_account_balance(),
  public.update_strategy_performance(),
  public.update_paper_trade_pnl(),
  public.update_trader_stats(),
  public.update_funding_operations_log_updated_at(),
  public.encrypt_user_exchange_keys(),
  public.demo_trade_credit_pnl(),
  public.enforce_risk_budget_on_agent_trade(),
  public.demo_account_force_initial(),
  public.create_demo_account_for_user(),
  public.b3_assert_valid_contract_symbol(),
  public.check_user_exists(text),
  public.encrypt_exchange_key(text),
  public.demo_owner(),
  public.demo_open_position(uuid, text, text, numeric, numeric, numeric, numeric, numeric),
  public.demo_close_position(uuid, numeric, text),
  public.demo_reset_account(),
  public.has_role(uuid, public.app_role)
from public, anon;

grant execute on function
  public.demo_owner(),
  public.demo_open_position(uuid, text, text, numeric, numeric, numeric, numeric, numeric),
  public.demo_close_position(uuid, numeric, text),
  public.demo_reset_account(),
  public.has_role(uuid, public.app_role)
to authenticated, service_role;

-- Funcoes de trigger/internas nao precisam ser chamadas por clientes: quem as
-- executa e o owner (SECURITY DEFINER) durante os triggers. Revogar de
-- authenticated fecha enumeracao de e-mail e criptografia arbitraria via RPC.
revoke execute on function
  public.b3_assert_valid_contract_symbol(),
  public.check_user_exists(text),
  public.create_demo_account_for_user(),
  public.demo_trade_credit_pnl(),
  public.encrypt_user_exchange_keys(),
  public.encrypt_exchange_key(text)
from authenticated;

-- Demais funcoes de trigger: executadas apenas pelo owner (SECURITY DEFINER),
-- nunca por RPC de cliente.
revoke execute on function
  public.update_updated_at_column(),
  public.handle_new_user(),
  public.handle_updated_at(),
  public.update_demo_account_balance(),
  public.update_strategy_performance(),
  public.update_paper_trade_pnl(),
  public.update_trader_stats(),
  public.update_real_accounts_updated_at(),
  public.update_funding_operations_log_updated_at(),
  public.demo_account_force_initial(),
  public.enforce_risk_budget_on_agent_trade()
from authenticated;

-- Avisos do Advisor: search_path mutavel em funcoes de trigger.
alter function public.update_real_accounts_updated_at() set search_path = public, pg_temp;
alter function public.update_funding_operations_log_updated_at() set search_path = public, pg_temp;

commit;
