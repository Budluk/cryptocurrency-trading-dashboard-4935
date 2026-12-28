# Checklist de go-live (dinheiro real)

Status atual: **nao habilitado**. O padrao do projeto e demo/paper; nenhuma ordem real
e enviada sem autorizacao explicita. O B3 permanece **somente sinais** (o painel nao
envia ordem a corretora).

## Pre-requisitos obrigatorios

- [ ] Autorizacao explicita do responsavel, registrada abaixo com data.
- [ ] Senha temporaria trocada e 2FA ativo em Supabase, GitHub e exchange.
- [ ] SMTP proprio configurado e recuperacao de senha testada de ponta a ponta.
- [ ] `tradingview-webhook` segue somente sinais B3 (HMAC v1): o caminho legado
      da TradingView com ordens reais foi removido e `TRADINGVIEW_ENABLE_LIVE`
      nao e mais lido por nenhuma funcao.
- [ ] Flags `<EXCHANGE>_ENABLE_LIVE` ausentes ou `false`.
- [ ] `place_order` com `dry_run: true` retorna `simulated: true` e nao cria ordem.
- [ ] Kill switch testado: para o robo e bloqueia novas ordens.
- [ ] Blacklist e horarios bloqueados revisados.
- [ ] Limites conferidos: 0,5%/trade; 3x-6x (teto 8x); stop <= 0,5%; -2%/dia;
      5 posicoes e 20 trades/dia.
- [ ] Nenhuma chave ou segredo em codigo, docs, issues, logs ou chat.

## Evidencia minima em demo (1-2 semanas)

- [ ] Drawdown diario e maximo dentro dos limites definidos.
- [ ] Nenhuma violacao de limite; rejeicoes e bloqueios registrados.
- [ ] Custos, slippage e latencia medidos e aceitaveis.
- [ ] Sequencia de perdas e taxa de acerto estaveis (sem promessa de lucro).
- [ ] Reiniciar app/PC nao deixa posicao orfa nem duplica ordens.
- [ ] Queda de rede/tunel e recuperacao testadas.

## Procedimento de ativacao (somente apos aprovacao)

1. Rodar o smoke: `place_order` em `dry_run`, `ai_status` e webhook B3 sem
   assinatura retornando 401.
2. Definir `<EXCHANGE>_ENABLE_LIVE=true` apenas na exchange escolhida (o
   webhook B3 continua somente sinais, sem enviar ordens).
3. Redeploy da funcao que le o flag, se necessario; confirmar que o runtime le o
   segredo atualizado.
4. Comecar com o menor tamanho permitido e acompanhar as primeiras operacoes.
5. Confirmar no primeiro trade real que a ordem foi registrada e que o kill
   switch responde.

## Rollback imediato

- Remover/desligar `<EXCHANGE>_ENABLE_LIVE`.
- Acionar o kill switch.
- Confirmar `simulated: true` (dry_run) e `mode: signal_only` no webhook B3 no
  proximo teste.
- Fechar posicoes abertas manualmente na exchange, se necessario.

## Registro da decisao

- Data:
- Responsavel:
- Escopo (exchange/contrato):
- Limite de capital:
- Observacoes:
