-- Versiona o ledger demo que hoje depende de estado criado fora do repositório.
-- A tabela e o trigger já existem em produção; esta migration é idempotente e
-- só cria o trigger canônico quando nenhum outro trigger de usuário existe,
-- para não creditar o PnL duas vezes.

CREATE TABLE IF NOT EXISTS public.demo_trades (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  demo_account_id UUID NOT NULL REFERENCES public.demo_accounts(id) ON DELETE CASCADE,
  symbol TEXT NOT NULL,
  side TEXT NOT NULL,
  entry_price NUMERIC NOT NULL,
  exit_price NUMERIC NOT NULL,
  quantity NUMERIC NOT NULL,
  pnl NUMERIC NOT NULL DEFAULT 0,
  closed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.demo_trades ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow anonymous access" ON public.demo_trades;
DROP POLICY IF EXISTS "Users can view own demo trades" ON public.demo_trades;
DROP POLICY IF EXISTS "Users can insert own demo trades" ON public.demo_trades;

CREATE POLICY "Users can view own demo trades"
ON public.demo_trades
FOR SELECT
USING (auth.uid() = user_id);

CREATE POLICY "Users can insert own demo trades"
ON public.demo_trades
FOR INSERT
WITH CHECK (auth.uid() = user_id);

GRANT SELECT, INSERT ON public.demo_trades TO authenticated;

-- O fechamento demo persiste a conta com a margem devolvida e insere o trade;
-- o trigger credita apenas o PnL. Gravar o PnL também no cliente dobraria o crédito.
CREATE OR REPLACE FUNCTION public.demo_trade_credit_pnl()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.demo_accounts
     SET current_balance = COALESCE(current_balance, 0) + COALESCE(NEW.pnl, 0),
         total_pnl = COALESCE(total_pnl, 0) + COALESCE(NEW.pnl, 0)
   WHERE id = NEW.demo_account_id;
  RETURN NEW;
END;
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_trigger
    WHERE tgrelid = 'public.demo_trades'::regclass
      AND NOT tgisinternal
  ) THEN
    CREATE TRIGGER demo_trade_credit_pnl
    AFTER INSERT ON public.demo_trades
    FOR EACH ROW
    EXECUTE FUNCTION public.demo_trade_credit_pnl();
  END IF;
END $$;
