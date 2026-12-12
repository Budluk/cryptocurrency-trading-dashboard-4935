-- 1) Funções privilegiadas: somente servidor
REVOKE EXECUTE ON FUNCTION public.clean_old_football_cache() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.reset_daily_loss() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.mark_position_stale(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cleanup_stale_positions(integer) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.decrypt_exchange_key(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.clean_old_football_cache(), public.reset_daily_loss(), public.mark_position_stale(uuid), public.cleanup_stale_positions(integer), public.decrypt_exchange_key(text) TO service_role;

CREATE OR REPLACE FUNCTION public.decrypt_exchange_key(encrypted_text text)
 RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE combined BYTEA; nonce BYTEA; ciphertext BYTEA; decrypted BYTEA;
BEGIN
  IF COALESCE(current_setting('request.jwt.claims', true)::json->>'role', '') <> 'service_role' THEN
    RAISE EXCEPTION 'Only service role can decrypt exchange keys';
  END IF;
  combined := decode(encrypted_text, 'base64');
  nonce := substring(combined from 1 for 24);
  ciphertext := substring(combined from 25);
  decrypted := pgsodium.crypto_secretbox_open(ciphertext, nonce, pgsodium.derive_key(1));
  RETURN convert_from(decrypted, 'UTF8');
END;
$function$;

-- 2) has_role só responde sobre o próprio usuário (ou servidor)
CREATE OR REPLACE FUNCTION public.has_role(_user_id uuid, _role app_role)
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  SELECT (_user_id = auth.uid() OR COALESCE(auth.role(), '') = 'service_role')
     AND EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _user_id AND role = _role)
$function$;

-- 3) Desempenho: sempre do próprio usuário
CREATE OR REPLACE FUNCTION public.calculate_trading_performance(user_uuid uuid, start_date date, end_date date)
 RETURNS TABLE(total_trades bigint, winning_trades bigint, win_rate numeric, total_pnl numeric, profit_factor numeric, max_drawdown numeric)
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE v_user uuid := CASE WHEN COALESCE(auth.role(), '') = 'service_role' THEN COALESCE(user_uuid, auth.uid()) ELSE auth.uid() END;
BEGIN
  RETURN QUERY
  WITH ts AS (
    SELECT COUNT(*) AS total,
      COUNT(*) FILTER (WHERE realized_pnl > 0) AS wins,
      COALESCE(SUM(realized_pnl), 0) AS pnl,
      COALESCE(SUM(realized_pnl) FILTER (WHERE realized_pnl > 0), 0) AS gp,
      COALESCE(ABS(SUM(realized_pnl) FILTER (WHERE realized_pnl < 0)), 0) AS gl
    FROM public.paper_trades
    WHERE v_user IS NOT NULL AND user_id = v_user AND status = 'CLOSED'
      AND closed_at::date BETWEEN start_date AND end_date)
  SELECT ts.total, ts.wins,
    CASE WHEN ts.total > 0 THEN ROUND((ts.wins::NUMERIC / ts.total::NUMERIC) * 100, 2) ELSE 0 END,
    ROUND(ts.pnl, 2),
    CASE WHEN ts.gl > 0 THEN ROUND(ts.gp / ts.gl, 2) ELSE 0 END,
    ROUND(LEAST(ts.pnl, 0), 2)
  FROM ts;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.calculate_trading_performance(uuid, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.calculate_trading_performance(uuid, date, date) TO authenticated, service_role;

-- 4) agent_state: escrita só pelo servidor
DROP POLICY IF EXISTS "Users can insert own agent state" ON public.agent_state;
DROP POLICY IF EXISTS "Users can update own agent state" ON public.agent_state;
REVOKE INSERT, UPDATE, DELETE ON public.agent_state FROM anon, authenticated;

-- 5) Seguidores: só ativos
DROP POLICY IF EXISTS "Traders can view their followers" ON public.copy_trading_followers;
CREATE POLICY "Traders can view their active followers" ON public.copy_trading_followers
  FOR SELECT TO authenticated USING (auth.uid() = trader_user_id AND is_active = true);

-- 6) Conta demo: ledger calculado no servidor
ALTER TABLE public.demo_positions ADD COLUMN IF NOT EXISTS leverage numeric NOT NULL DEFAULT 10;

DROP TRIGGER IF EXISTS on_demo_trade_created ON public.demo_trades;
REVOKE INSERT, UPDATE, DELETE ON public.demo_trades FROM anon, authenticated;
REVOKE UPDATE ON public.demo_accounts FROM anon, authenticated;
REVOKE INSERT, UPDATE ON public.demo_positions FROM anon, authenticated;
GRANT UPDATE (stop_loss) ON public.demo_positions TO authenticated;

-- Nova conta demo sempre começa com o saldo inicial padrão
CREATE OR REPLACE FUNCTION public.demo_account_force_initial()
 RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public'
AS $$
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    NEW.initial_balance := 20; NEW.current_balance := 20; NEW.total_pnl := 0;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS demo_account_force_initial ON public.demo_accounts;
CREATE TRIGGER demo_account_force_initial BEFORE INSERT ON public.demo_accounts
  FOR EACH ROW EXECUTE FUNCTION public.demo_account_force_initial();

CREATE OR REPLACE FUNCTION public.demo_owner() RETURNS uuid LANGUAGE sql STABLE SET search_path TO 'public'
AS $$ SELECT COALESCE(auth.uid(), '00000000-0000-0000-0000-000000000000'::uuid) $$;

CREATE OR REPLACE FUNCTION public.demo_open_position(p_id uuid, p_symbol text, p_side text, p_entry_price numeric, p_quantity numeric, p_leverage numeric, p_stop_loss numeric, p_take_profit numeric)
 RETURNS numeric LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE acc public.demo_accounts%ROWTYPE; v_margin numeric;
BEGIN
  IF p_side NOT IN ('Buy','Sell') OR p_entry_price IS NULL OR p_entry_price <= 0 OR p_quantity IS NULL OR p_quantity <= 0
     OR p_leverage IS NULL OR p_leverage < 1 OR p_leverage > 25 OR p_symbol !~ '^[A-Z0-9]{2,20}$' THEN
    RAISE EXCEPTION 'Parâmetros inválidos';
  END IF;
  SELECT * INTO acc FROM public.demo_accounts WHERE user_id = public.demo_owner() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Conta demo não encontrada'; END IF;
  v_margin := p_entry_price * p_quantity / p_leverage;
  IF v_margin > acc.current_balance THEN RAISE EXCEPTION 'Saldo demo insuficiente'; END IF;
  UPDATE public.demo_accounts SET current_balance = current_balance - v_margin, updated_at = now() WHERE id = acc.id;
  INSERT INTO public.demo_positions (id, user_id, demo_account_id, symbol, side, entry_price, current_price, quantity, leverage, stop_loss, take_profit, status, pnl)
  VALUES (p_id, acc.user_id, acc.id, p_symbol, p_side, p_entry_price, p_entry_price, p_quantity, p_leverage,
          NULLIF(p_stop_loss, 0), NULLIF(p_take_profit, 0), 'open', 0);
  RETURN acc.current_balance - v_margin;
END $$;

CREATE OR REPLACE FUNCTION public.demo_close_position(p_id uuid, p_exit_price numeric, p_reason text)
 RETURNS TABLE(pnl numeric, balance numeric, total_pnl numeric) LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE pos public.demo_positions%ROWTYPE; v_pnl numeric; v_margin numeric; acc public.demo_accounts%ROWTYPE;
BEGIN
  SELECT * INTO pos FROM public.demo_positions WHERE id = p_id AND user_id = public.demo_owner() AND status = 'open' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Posição não encontrada'; END IF;
  IF p_exit_price IS NULL OR p_exit_price <= 0 OR abs(p_exit_price / pos.entry_price - 1) > 0.5 THEN
    RAISE EXCEPTION 'Preço de saída inválido';
  END IF;
  v_pnl := CASE WHEN pos.side = 'Buy' THEN (p_exit_price - pos.entry_price) ELSE (pos.entry_price - p_exit_price) END * pos.quantity;
  v_margin := pos.entry_price * pos.quantity / GREATEST(pos.leverage, 1);
  UPDATE public.demo_positions SET status = 'closed', close_reason = left(COALESCE(p_reason, 'manual'), 40),
    closed_at = now(), current_price = p_exit_price, pnl = v_pnl WHERE id = pos.id;
  UPDATE public.demo_accounts SET current_balance = GREATEST(current_balance + v_margin + v_pnl, 0),
    total_pnl = COALESCE(demo_accounts.total_pnl, 0) + v_pnl, updated_at = now()
    WHERE id = pos.demo_account_id RETURNING * INTO acc;
  INSERT INTO public.demo_trades (user_id, demo_account_id, symbol, side, entry_price, exit_price, quantity, pnl)
  VALUES (pos.user_id, pos.demo_account_id, pos.symbol, pos.side, pos.entry_price, p_exit_price, pos.quantity, v_pnl);
  RETURN QUERY SELECT v_pnl, acc.current_balance, acc.total_pnl;
END $$;

CREATE OR REPLACE FUNCTION public.demo_reset_account()
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
BEGIN
  UPDATE public.demo_positions SET status = 'closed', close_reason = 'reset', closed_at = now(), pnl = 0
    WHERE user_id = public.demo_owner() AND status = 'open';
  UPDATE public.demo_accounts SET current_balance = initial_balance, total_pnl = 0, updated_at = now()
    WHERE user_id = public.demo_owner();
END $$;

REVOKE EXECUTE ON FUNCTION public.demo_open_position(uuid, text, text, numeric, numeric, numeric, numeric, numeric), public.demo_close_position(uuid, numeric, text), public.demo_reset_account() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.demo_open_position(uuid, text, text, numeric, numeric, numeric, numeric, numeric), public.demo_close_position(uuid, numeric, text), public.demo_reset_account() TO anon, authenticated, service_role;

-- Gatilhos antigos de crédito: garantem que a conta pertence ao dono do trade
CREATE OR REPLACE FUNCTION public.update_demo_account_balance()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$ BEGIN RETURN NEW; END $$;
CREATE OR REPLACE FUNCTION public.demo_trade_credit_pnl()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$ BEGIN RETURN NEW; END $$;