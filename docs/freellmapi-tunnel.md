# FreeLLMAPI com endereço público (túnel)

O roteador de IA procura primeiro o FreeLLMAPI (`FREELLMAPI_URL` + `FREELLMAPI_KEY`).
Sem endereço público, o chat cai no Groq. Para usar o FreeLLMAPI, o app desktop
(`FreeLLMAPI.exe`) precisa estar aberto e um túnel precisa apontar para a porta local.

## Situação atual

- FreeLLMAPI escuta em `http://127.0.0.1:31415` (config em `%APPDATA%\FreeLLMAPI\config.json`).
- O túnel rápido do Cloudflare (`cloudflared tunnel --url http://127.0.0.1:31415`) foi iniciado
  e a URL `https://<aleatória>.trycloudflare.com` está gravada no segredo `FREELLMAPI_URL`.
- A chave unificada do FreeLLMAPI foi copiada da página **Chaves → Chave de API unificada**
  para o segredo `FREELLMAPI_KEY`.
- Diagnóstico do chat: provedor `freellmapi`, `fallback: false`; se o túnel cair, volta ao Groq.

## Limitação importante

Túnel rápido **não tem URL fixa**. Se o processo do `cloudflared` ou o PC reiniciar,
a URL muda e o segredo precisa ser atualizado. Para uso contínuo, use um túnel nomeado
(conta Cloudflare + domínio) ou hospede o FreeLLMAPI em um servidor.

## Como religar o túnel rápido

Forma rápida: rode

```powershell
powershell -ExecutionPolicy Bypass -File scripts/start-ai-stack.ps1
```

O script abre o FreeLLMAPI se necessário, sobe o `cloudflared` e imprime a URL pública.

Passo a passo manual:

1. Abra o `FreeLLMAPI.exe` e confirme que ele responde em `http://127.0.0.1:31415`.
2. Rode o binário do `cloudflared`:

   ```powershell
   cloudflared tunnel --url http://127.0.0.1:31415
   ```

3. Copie a URL `https://....trycloudflare.com` exibida no terminal.
4. No painel do Supabase, abra **Edge Functions → Secrets → FREELLMAPI_URL** e cole a URL
   (sem `/v1`; o roteador normaliza).
5. Rode o diagnóstico do chat no app e confira `provider: freellmapi`.

O `cloudflared` fica em `%LOCALAPPDATA%\cloudflared\cloudflared.exe` e os logs do túnel
em `%LOCALAPPDATA%\cloudflared\tunnel.log`.

## Segurança

- O FreeLLMAPI exige a chave unificada; uma chamada sem `Authorization` recebe **401**.
- O túnel expõe somente a porta 31415 do próprio FreeLLMAPI, não o restante da máquina.
- Nunca grave a chave no repositório: ela vive apenas no segredo do Supabase.
