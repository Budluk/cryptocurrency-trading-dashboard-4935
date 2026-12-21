-- =============================================
-- AGENDA DE CONTRATOS B3 CORRIGIDA (20/12/2026)
-- WINF27 nunca existiu: o WIN vence na quarta-feira mais proxima do dia 15
-- dos meses pares (letras G, J, M, Q, V, Z). O WDO vence no primeiro dia
-- util de cada mes. A agenda e gerada de 2026 a 2029 por src/lib/b3Contracts.ts
-- e espelhada em supabase/functions/_shared/exchangeRegistry.ts.
-- B3 continua somente sinais/simulacao paper: nenhuma ordem real.
-- =============================================

-- Remove WINF27 (incorreto) e qualquer simbolo fora da agenda gerada.
DELETE FROM public.b3_contracts
WHERE symbol NOT IN ('WINZ26', 'WDOZ26', 'WING27', 'WINJ27', 'WINM27', 'WINQ27', 'WINV27', 'WINZ27', 'WING28', 'WINJ28', 'WINM28', 'WINQ28', 'WINV28', 'WINZ28', 'WING29', 'WINJ29', 'WINM29', 'WINQ29', 'WINV29', 'WINZ29', 'WDOF27', 'WDOG27', 'WDOH27', 'WDOJ27', 'WDOK27', 'WDOM27', 'WDON27', 'WDOQ27', 'WDOU27', 'WDOV27', 'WDOX27', 'WDOZ27', 'WDOF28', 'WDOG28', 'WDOH28', 'WDOJ28', 'WDOK28', 'WDOM28', 'WDON28', 'WDOQ28', 'WDOU28', 'WDOV28', 'WDOX28', 'WDOZ28', 'WDOF29', 'WDOG29', 'WDOH29', 'WDOJ29', 'WDOK29', 'WDOM29', 'WDON29', 'WDOQ29', 'WDOU29', 'WDOV29', 'WDOX29', 'WDOZ29');

INSERT INTO public.b3_contracts (symbol, valid_from, expires_at, ativo) VALUES
  ('WINZ26', DATE '2026-01-01', DATE '2026-12-16', true),
  ('WDOZ26', DATE '2026-01-01', DATE '2026-12-01', true),
  ('WING27', DATE '2026-12-17', DATE '2027-02-17', true),
  ('WINJ27', DATE '2027-02-18', DATE '2027-04-14', true),
  ('WINM27', DATE '2027-04-15', DATE '2027-06-16', true),
  ('WINQ27', DATE '2027-06-17', DATE '2027-08-18', true),
  ('WINV27', DATE '2027-08-19', DATE '2027-10-13', true),
  ('WINZ27', DATE '2027-10-14', DATE '2027-12-15', true),
  ('WING28', DATE '2027-12-16', DATE '2028-02-16', true),
  ('WINJ28', DATE '2028-02-17', DATE '2028-04-12', true),
  ('WINM28', DATE '2028-04-13', DATE '2028-06-14', true),
  ('WINQ28', DATE '2028-06-15', DATE '2028-08-16', true),
  ('WINV28', DATE '2028-08-17', DATE '2028-10-18', true),
  ('WINZ28', DATE '2028-10-19', DATE '2028-12-13', true),
  ('WING29', DATE '2028-12-14', DATE '2029-02-14', true),
  ('WINJ29', DATE '2029-02-15', DATE '2029-04-18', true),
  ('WINM29', DATE '2029-04-19', DATE '2029-06-13', true),
  ('WINQ29', DATE '2029-06-14', DATE '2029-08-15', true),
  ('WINV29', DATE '2029-08-16', DATE '2029-10-17', true),
  ('WINZ29', DATE '2029-10-18', DATE '2029-12-12', true),
  ('WDOF27', DATE '2026-12-02', DATE '2027-01-04', true),
  ('WDOG27', DATE '2027-01-05', DATE '2027-02-01', true),
  ('WDOH27', DATE '2027-02-02', DATE '2027-03-01', true),
  ('WDOJ27', DATE '2027-03-02', DATE '2027-04-01', true),
  ('WDOK27', DATE '2027-04-02', DATE '2027-05-03', true),
  ('WDOM27', DATE '2027-05-04', DATE '2027-06-01', true),
  ('WDON27', DATE '2027-06-02', DATE '2027-07-01', true),
  ('WDOQ27', DATE '2027-07-02', DATE '2027-08-02', true),
  ('WDOU27', DATE '2027-08-03', DATE '2027-09-01', true),
  ('WDOV27', DATE '2027-09-02', DATE '2027-10-01', true),
  ('WDOX27', DATE '2027-10-02', DATE '2027-11-01', true),
  ('WDOZ27', DATE '2027-11-02', DATE '2027-12-01', true),
  ('WDOF28', DATE '2027-12-02', DATE '2028-01-03', true),
  ('WDOG28', DATE '2028-01-04', DATE '2028-02-01', true),
  ('WDOH28', DATE '2028-02-02', DATE '2028-03-01', true),
  ('WDOJ28', DATE '2028-03-02', DATE '2028-04-03', true),
  ('WDOK28', DATE '2028-04-04', DATE '2028-05-02', true),
  ('WDOM28', DATE '2028-05-03', DATE '2028-06-01', true),
  ('WDON28', DATE '2028-06-02', DATE '2028-07-03', true),
  ('WDOQ28', DATE '2028-07-04', DATE '2028-08-01', true),
  ('WDOU28', DATE '2028-08-02', DATE '2028-09-01', true),
  ('WDOV28', DATE '2028-09-02', DATE '2028-10-02', true),
  ('WDOX28', DATE '2028-10-03', DATE '2028-11-01', true),
  ('WDOZ28', DATE '2028-11-02', DATE '2028-12-01', true),
  ('WDOF29', DATE '2028-12-02', DATE '2029-01-02', true),
  ('WDOG29', DATE '2029-01-03', DATE '2029-02-01', true),
  ('WDOH29', DATE '2029-02-02', DATE '2029-03-01', true),
  ('WDOJ29', DATE '2029-03-02', DATE '2029-04-02', true),
  ('WDOK29', DATE '2029-04-03', DATE '2029-05-02', true),
  ('WDOM29', DATE '2029-05-03', DATE '2029-06-01', true),
  ('WDON29', DATE '2029-06-02', DATE '2029-07-02', true),
  ('WDOQ29', DATE '2029-07-03', DATE '2029-08-01', true),
  ('WDOU29', DATE '2029-08-02', DATE '2029-09-03', true),
  ('WDOV29', DATE '2029-09-04', DATE '2029-10-01', true),
  ('WDOX29', DATE '2029-10-02', DATE '2029-11-01', true),
  ('WDOZ29', DATE '2029-11-02', DATE '2029-12-03', true)
ON CONFLICT (symbol) DO UPDATE
  SET valid_from = EXCLUDED.valid_from,
      expires_at = EXCLUDED.expires_at,
      ativo = EXCLUDED.ativo;
