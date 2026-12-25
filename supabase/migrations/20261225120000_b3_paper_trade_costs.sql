-- Detalhamento opcional do resultado paper B3: estrategia de origem, bruto,
-- emolumentos/corretagem e IR day trade. Nada aqui envia ordem; sao apenas
-- colunas informativas para o relatorio (result_brl continua sendo o liquido).
alter table public.b3_paper_trades
  add column if not exists strategy text check (strategy is null or char_length(strategy) between 1 and 40),
  add column if not exists gross_brl numeric,
  add column if not exists fees_brl numeric check (fees_brl is null or fees_brl >= 0),
  add column if not exists ir_brl numeric check (ir_brl is null or ir_brl >= 0);
