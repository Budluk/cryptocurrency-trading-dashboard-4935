import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { toast } from 'sonner';
import { credentialExchanges, exchangeRequiresPassphrase, getExchangeInfo } from '@/config/exchanges';
import { invokeExchange } from '@/lib/invokeExchange';
import { KeyRound, RefreshCw, Trash2 } from 'lucide-react';

type SavedExchangeKey = {
  exchange: string;
  hint: string;
  createdAt: string;
  updatedAt: string;
};

type KeysListResponse = { keys: SavedExchangeKey[] };

const inputClass = 'min-h-10 w-full rounded-md border border-border bg-background px-3 py-2 text-sm';

const formatDate = (value: string) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? '—'
    : date.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
};

const exchangeLabel = (id: string) => getExchangeInfo(id)?.name ?? id;

export const ExchangeApiKeysPanel = () => {
  const queryClient = useQueryClient();
  const exchanges = credentialExchanges();
  const [exchange, setExchange] = useState('BINANCE');
  const [apiKey, setApiKey] = useState('');
  const [apiSecret, setApiSecret] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<SavedExchangeKey | null>(null);

  const selected = getExchangeInfo(exchange) ?? exchanges[0];
  const needsPassphrase = exchangeRequiresPassphrase(selected);

  const keysQuery = useQuery({
    queryKey: ['exchange-api-keys'],
    queryFn: async () => {
      const response = await invokeExchange<KeysListResponse>('exchange_keys_list');
      if (!response.ok) throw new Error(response.error || 'Falha ao carregar as APIs salvas.');
      return response.data?.keys ?? [];
    },
    retry: false,
  });

  const saveMutation = useMutation({
    mutationFn: async () => {
      const response = await invokeExchange<{ saved: boolean; exchange: string; hint?: string }>('exchange_keys_save', {
        exchange,
        apiKey,
        apiSecret,
        passphrase: needsPassphrase ? passphrase : undefined,
      });
      if (!response.ok) throw new Error(response.error || 'Não foi possível salvar a API.');
      return response.data;
    },
    onSuccess: (result) => {
      setApiKey('');
      setApiSecret('');
      setPassphrase('');
      setFormError(null);
      toast.success('API salva', {
        description: `${exchangeLabel(exchange)}${result?.hint ? ` · ${result.hint}` : ''} · chave cifrada no servidor.`,
      });
      void queryClient.invalidateQueries({ queryKey: ['exchange-api-keys'] });
    },
    onError: (error) => {
      const message = error instanceof Error ? error.message : 'Não foi possível salvar a API.';
      setFormError(message);
      toast.error('Falha ao salvar API', { description: message });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (target: SavedExchangeKey) => {
      const response = await invokeExchange<{ removed: boolean }>('exchange_keys_delete', { exchange: target.exchange });
      if (!response.ok) throw new Error(response.error || 'Não foi possível remover a API.');
      return response.data;
    },
    onSuccess: (_result, target) => {
      setRemoving(null);
      toast.success('API removida', { description: `${exchangeLabel(target.exchange)} · a chave salva foi apagada.` });
      void queryClient.invalidateQueries({ queryKey: ['exchange-api-keys'] });
    },
    onError: (error) => {
      toast.error('Falha ao remover API', {
        description: error instanceof Error ? error.message : 'Não foi possível remover a API.',
      });
    },
  });

  const changeExchange = (value: string) => {
    setExchange(value);
    setApiKey('');
    setApiSecret('');
    setPassphrase('');
    setFormError(null);
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);
    if (!apiKey.trim() || !apiSecret.trim()) {
      setFormError('Preencha a API Key e a API Secret.');
      return;
    }
    if (needsPassphrase && !passphrase.trim()) {
      setFormError('Esta corretora exige a passphrase da API.');
      return;
    }
    saveMutation.mutate();
  };

  const savedKeys = keysQuery.data ?? [];

  return (
    <Card aria-label="APIs das corretoras" className="workspace-card">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle className="flex items-center gap-2 text-lg">
          <KeyRound aria-hidden="true" className="h-5 w-5 text-primary" />
          APIs das corretoras
        </CardTitle>
        <Badge variant="outline">Cifrada no servidor</Badge>
      </CardHeader>
      <CardContent className="grid gap-6 lg:grid-cols-2">
        <form onSubmit={submit} className="space-y-4" aria-label="Cadastrar API de corretora">
          <p className="text-sm text-muted-foreground">
            Cadastre a chave de API da corretora para o seu usuário. A chave é cifrada no servidor e
            não fica salva neste navegador; depois de salvar, apenas os 4 últimos caracteres aparecem.
          </p>

          <div className="space-y-2">
            <label htmlFor="exchange-api-exchange" className="text-sm font-medium">Corretora</label>
            <select
              id="exchange-api-exchange"
              value={exchange}
              onChange={(event) => changeExchange(event.target.value)}
              className={inputClass}
              disabled={saveMutation.isPending}
            >
              {exchanges.map((info) => (
                <option key={info.id} value={info.id}>
                  {info.name}{info.paper ? ' (testes)' : ''}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-2">
            <label htmlFor="exchange-api-key" className="text-sm font-medium">API Key</label>
            <Input
              id="exchange-api-key"
              name="exchange-api-key"
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
              placeholder="Chave de API gerada na corretora"
              autoComplete="off"
              spellCheck={false}
              maxLength={256}
              disabled={saveMutation.isPending}
            />
          </div>

          <div className="space-y-2">
            <label htmlFor="exchange-api-secret" className="text-sm font-medium">API Secret</label>
            <Input
              id="exchange-api-secret"
              name="exchange-api-secret"
              type="password"
              value={apiSecret}
              onChange={(event) => setApiSecret(event.target.value)}
              placeholder="Segredo da API (não será exibido depois)"
              autoComplete="new-password"
              spellCheck={false}
              maxLength={256}
              disabled={saveMutation.isPending}
            />
          </div>

          {needsPassphrase && (
            <div className="space-y-2">
              <label htmlFor="exchange-api-passphrase" className="text-sm font-medium">Passphrase da API</label>
              <Input
                id="exchange-api-passphrase"
                name="exchange-api-passphrase"
                type="password"
                value={passphrase}
                onChange={(event) => setPassphrase(event.target.value)}
                placeholder="Exigida por OKX, Bitget e KuCoin"
                autoComplete="new-password"
                spellCheck={false}
                maxLength={256}
                disabled={saveMutation.isPending}
              />
            </div>
          )}

          {/* Dica de segurança específica da corretora selecionada. */}
          <div className="space-y-1 rounded-md border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
            {selected.paper ? (
              <p>Ambiente de testes (paper): nenhuma ordem real é enviada, mesmo com a chave cadastrada.</p>
            ) : (
              <p>
                Salvar a chave libera apenas consultas de leitura. Ordens reais continuam bloqueadas até
                a liberação explícita no servidor (<code>{selected.enableFlag}</code>), a confirmação no chat
                e os limites de risco.
              </p>
            )}
            <p>Use uma chave sem permissão de saque e, de preferência, restrita aos IPs do servidor.</p>
          </div>

          {formError && <p role="alert" className="text-sm text-destructive">{formError}</p>}

          <Button type="submit" disabled={saveMutation.isPending} className="w-full sm:w-auto">
            {saveMutation.isPending ? 'Salvando…' : 'Salvar API'}
          </Button>
        </form>

        <section aria-label="APIs salvas" className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">APIs salvas</h3>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => void keysQuery.refetch()}
              disabled={keysQuery.isFetching}
            >
              <RefreshCw aria-hidden="true" className={`mr-2 h-4 w-4 ${keysQuery.isFetching ? 'animate-spin' : ''}`} />
              Atualizar
            </Button>
          </div>

          {keysQuery.isLoading && <p className="text-sm text-muted-foreground">Carregando APIs salvas…</p>}

          {keysQuery.error && (
            <div role="alert" className="space-y-2 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
              <p>Não foi possível carregar as APIs salvas. Confira sua sessão de administrador e tente de novo.</p>
              <Button type="button" variant="outline" size="sm" onClick={() => void keysQuery.refetch()}>
                Tentar novamente
              </Button>
            </div>
          )}

          {!keysQuery.isLoading && !keysQuery.error && savedKeys.length === 0 && (
            <p className="rounded-md border border-dashed border-border p-4 text-sm text-muted-foreground">
              Nenhuma API salva ainda. Ao cadastrar, a corretora aparece aqui com a dica da chave e a data da última alteração.
            </p>
          )}

          {savedKeys.length > 0 && (
            <ul className="divide-y divide-border rounded-md border border-border">
              {savedKeys.map((item) => (
                <li key={item.exchange} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
                  <div className="space-y-1">
                    <p className="font-medium">{exchangeLabel(item.exchange)}</p>
                    <p className="text-xs text-muted-foreground tabular-nums">
                      {item.hint || '••••'} · atualizada em {formatDate(item.updatedAt)}
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="text-destructive hover:text-destructive"
                    onClick={() => setRemoving(item)}
                    aria-label={`Remover API da ${exchangeLabel(item.exchange)}`}
                  >
                    <Trash2 aria-hidden="true" className="mr-2 h-4 w-4" />
                    Remover
                  </Button>
                </li>
              ))}
            </ul>
          )}

          <p className="text-xs text-muted-foreground">
            As chaves são gravadas cifradas (AES-GCM) e só podem ser lidas pelo servidor. Esta tela não
            mostra a chave nem o segredo completos. Para trocar uma chave, cadastre novamente a mesma corretora.
          </p>
          <p className="text-xs text-muted-foreground">
            A Bybit continua usando as credenciais do servidor (caminho nativo) e a B3 só recebe sinais.
            Nenhuma ordem real é enviada sem confirmação explícita.
          </p>
        </section>
      </CardContent>

      <Dialog open={Boolean(removing)} onOpenChange={(isOpen) => { if (!isOpen) setRemoving(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remover API da {removing ? exchangeLabel(removing.exchange) : ''}?</DialogTitle>
            <DialogDescription>
              A chave salva para este usuário será apagada. Se havia uma chave no ambiente do servidor, ela volta a valer.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setRemoving(null)} disabled={deleteMutation.isPending}>
              Cancelar
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => { if (removing) deleteMutation.mutate(removing); }}
              disabled={deleteMutation.isPending}
            >
              {deleteMutation.isPending ? 'Removendo…' : 'Remover API'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
};
