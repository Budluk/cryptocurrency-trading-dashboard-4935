# Sobe o FreeLLMAPI + tunel do Cloudflare e mostra a URL publica.
# Uso: powershell -ExecutionPolicy Bypass -File scripts/start-ai-stack.ps1
param(
  [string]$FreeLlmApiExe = "$env:USERPROFILE\Downloads\FreeLLMAPI\FreeLLMAPI.exe",
  [string]$CloudflaredExe = "$env:LOCALAPPDATA\cloudflared\cloudflared.exe",
  [int]$Port = 31415
)

$ErrorActionPreference = "Stop"

function Test-Port {
  param([int]$P)
  return [bool](Get-NetTCPConnection -State Listen -LocalPort $P -ErrorAction SilentlyContinue)
}

if (-not (Test-Path $FreeLlmApiExe)) { throw "FreeLLMAPI nao encontrado em $FreeLlmApiExe" }
if (-not (Test-Path $CloudflaredExe)) { throw "cloudflared nao encontrado em $CloudflaredExe" }

if (-not (Test-Port $Port)) {
  Write-Host "Abrindo FreeLLMAPI..."
  Start-Process -FilePath $FreeLlmApiExe | Out-Null
  $deadline = (Get-Date).AddSeconds(90)
  while (-not (Test-Port $Port) -and (Get-Date) -lt $deadline) { Start-Sleep -Seconds 2 }
  if (-not (Test-Port $Port)) { throw "FreeLLMAPI nao abriu a porta $Port" }
}

$running = Get-CimInstance Win32_Process -Filter "Name = 'cloudflared.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -match "--url" }
if (-not $running) {
  $cfDir = Split-Path $CloudflaredExe -Parent
  $log = Join-Path $cfDir "tunnel.log"
  Remove-Item $log, "$cfDir\tunnel-err.log" -Force -ErrorAction SilentlyContinue
  Write-Host "Abrindo tunel..."
  Start-Process -FilePath $CloudflaredExe `
    -ArgumentList "tunnel", "--url", "http://127.0.0.1:$Port", "--no-autoupdate" `
    -RedirectStandardOutput $log -RedirectStandardError "$cfDir\tunnel-err.log" `
    -WindowStyle Hidden | Out-Null
} else {
  $cfDir = Split-Path $CloudflaredExe -Parent
  $log = Join-Path $cfDir "tunnel.log"
}

$url = $null
$deadline = (Get-Date).AddSeconds(90)
while (-not $url -and (Get-Date) -lt $deadline) {
  Start-Sleep -Seconds 2
  $text = ""
  if (Test-Path $log) { $text += (Get-Content $log -Raw -ErrorAction SilentlyContinue) }
  $err = Join-Path $cfDir "tunnel-err.log"
  if (Test-Path $err) { $text += (Get-Content $err -Raw -ErrorAction SilentlyContinue) }
  $m = [regex]::Match($text, "https://[a-z0-9-]+\.trycloudflare\.com")
  if ($m.Success) { $url = $m.Value }
}

if (-not $url) { throw "Nao encontrei a URL do tunel no log. Veja $log" }

Write-Host ""
Write-Host "URL publica: $url"
Write-Host "Atualize o segredo FREELLMAPI_URL no Supabase (Edge Functions > Secrets)."
Write-Host "Depois rode o diagnostico do chat e confirme provider=freellmapi."
