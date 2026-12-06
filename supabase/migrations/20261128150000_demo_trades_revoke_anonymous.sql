-- A política legada usa o UUID zero como sentinela e concede todos os comandos.
-- Mesmo não expondo registros, ela é redundante e ampla; remova-a para manter
-- apenas as políticas autenticadas por auth.uid() em demo_trades.
DROP POLICY IF EXISTS "Anonymous user can access demo trades" ON public.demo_trades;
