# Keeps the FormVault web API up and published. Safe to run again and again (scheduled task \contest-pm\formvault-web, every 30 min and at logon).
#   1. node src/web.ts on 127.0.0.1:8787 (hidden, secrets from the local vault, values never written to disk)
#   2. a cloudflared quick tunnel to it (hidden). Its https URL changes when it restarts, so
#   3. the URL is written to api.json on gh-pages; the static page (class-now.github.io/formvault/app/) reads it.
# Usage: pwsh -NoProfile -File run-web.ps1 [-Pages <gh-pages worktree>] [-LogDir <dir>]
param(
  [string]$Pages = "C:\For Claude\formvault-public-pages",
  [string]$LogDir = "C:\For Claude\contest-pm-logs",
  [int]$Port = 8787
)
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
New-Item -ItemType Directory -Force $LogDir | Out-Null
$log = Join-Path $LogDir 'fv-web.log'
function Write-Log([string]$m) { Add-Content -Path $log -Value ("{0} {1}" -f (Get-Date -Format 's'), $m) }
function Test-Url([string]$u) {
  try { return (Invoke-WebRequest -Uri $u -TimeoutSec 15 -UseBasicParsing).StatusCode -eq 200 } catch { return $false }
}
function Alive([string]$pidFile) {
  if (-not (Test-Path $pidFile)) { return $false }
  $id = [int](Get-Content $pidFile -Raw)
  return [bool](Get-Process -Id $id -ErrorAction SilentlyContinue)
}
try {
  $apiPid = Join-Path $LogDir 'fv-web.pid'
  $tunPid = Join-Path $LogDir 'fv-tunnel.pid'
  $tunLog = Join-Path $LogDir 'fv-tunnel.log'

  # 1. API
  if (-not (Test-Url "http://127.0.0.1:$Port/api/health")) {
    if (Alive $apiPid) { Stop-Process -Id ([int](Get-Content $apiPid -Raw)) -Force -ErrorAction SilentlyContinue }
    $env:T3N_API_KEY = (secret get t3n-api-key | Out-String).Trim()
    if (-not $env:FORMVAULT_TENANT) { $env:FORMVAULT_TENANT = "did:t3n:1479a36d84e45766f91c1ebc6ed8c6d00355a874" }
    if (-not $env:FORMVAULT_ORG) { $env:FORMVAULT_ORG = "did:t3n:669f396243dd3c370154d8d03f7c250332bbfe05" }
    if (-not $env:T3N_ENV) { $env:T3N_ENV = "sandbox" }
    if (-not $env:FORMVAULT_RELAY_URL) { $env:FORMVAULT_RELAY_URL = "https://script.google.com/macros/s/AKfycbycds-01bu7fQdBqRruoXq7Lqx_irAqorF9IgDBWrYQiddtluxjnT4FgR50oH_CHFUf/exec" }
    $env:FORMVAULT_WEB_PORT = "$Port"
    $p = Start-Process node -ArgumentList "node_modules/tsx/dist/cli.mjs", "src/web.ts" -WindowStyle Hidden -PassThru `
      -RedirectStandardOutput (Join-Path $LogDir 'fv-web.out.log') -RedirectStandardError (Join-Path $LogDir 'fv-web.err.log')
    Set-Content $apiPid $p.Id
    for ($i = 0; $i -lt 30 -and -not (Test-Url "http://127.0.0.1:$Port/api/health"); $i++) { Start-Sleep 2 }
    if (-not (Test-Url "http://127.0.0.1:$Port/api/health")) { throw "web API did not come up (see fv-web.err.log)" }
    Write-Log "api started pid=$($p.Id)"
  }

  # 2. tunnel: reuse it while its URL still reaches the API
  $url = $null
  if ((Alive $tunPid) -and (Test-Path $tunLog)) {
    $m = Select-String -Path $tunLog -Pattern 'https://[a-z0-9-]+\.trycloudflare\.com' | Select-Object -Last 1
    if ($m) { $url = $m.Matches[0].Value }
    if (-not ($url -and (Test-Url "$url/api/health"))) {
      Stop-Process -Id ([int](Get-Content $tunPid -Raw)) -Force -ErrorAction SilentlyContinue
      $url = $null
    }
  }
  if (-not $url) {
    $cf = (Get-Command cloudflared).Source
    if (Test-Path $tunLog) { Remove-Item $tunLog -Force }
    $t = Start-Process $cf -ArgumentList "tunnel", "--no-autoupdate", "--url", "http://127.0.0.1:$Port", "--logfile", "`"$tunLog`"" -WindowStyle Hidden -PassThru
    Set-Content $tunPid $t.Id
    for ($i = 0; $i -lt 45 -and -not $url; $i++) {
      Start-Sleep 2
      if (Test-Path $tunLog) {
        $m = Select-String -Path $tunLog -Pattern 'https://[a-z0-9-]+\.trycloudflare\.com' | Select-Object -Last 1
        if ($m) { $url = $m.Matches[0].Value }
      }
    }
    if (-not $url) { throw "cloudflared gave no URL (see fv-tunnel.log)" }
    for ($i = 0; $i -lt 30 -and -not (Test-Url "$url/api/health"); $i++) { Start-Sleep 2 }
    Write-Log "tunnel started pid=$($t.Id) $url"
  }

  # 3. publish api.json (and the page) when they changed
  git -C $Pages pull --rebase -q origin gh-pages 2>&1 | Out-Null
  $apiJson = Join-Path $Pages 'api.json'
  # "Sign in with Google" turns on when the web client ID is known (public value; from the env or google-client-id.txt next to this script).
  # Line 1 of google-client-id.txt is the ID; a second line "default" makes Google the default for everyone (googleDefault).
  # Without it the page shows Google only on links with ?google=1, so it can be tried before the consent screen is published.
  $gid = $env:FORMVAULT_GOOGLE_CLIENT_ID
  $gdef = $env:FORMVAULT_GOOGLE_DEFAULT -eq '1'
  $gidFile = Join-Path $PSScriptRoot 'google-client-id.txt'
  if (-not $gid -and (Test-Path $gidFile)) {
    $lines = @(Get-Content $gidFile | ForEach-Object { $_.Trim() } | Where-Object { $_ })
    if ($lines.Count) { $gid = $lines[0] }
    if ($lines.Count -gt 1 -and $lines[1] -eq 'default') { $gdef = $true }
  }
  $conf = [ordered]@{ base = $url }
  if ($gid) { $conf.googleClientId = $gid; if ($gdef) { $conf.googleDefault = $true } }
  $want = ($conf | ConvertTo-Json -Compress)
  $changed = $false
  if (-not (Test-Path $apiJson) -or ((Get-Content $apiJson -Raw).Trim() -ne $want)) { Set-Content -Path $apiJson -Value $want -NoNewline; $changed = $true }
  foreach ($f in 'index.html', 'privacy.html') {
    $page = Join-Path $PSScriptRoot "..\web\$f"
    $dst = Join-Path $Pages "app\$f"
    if ((Test-Path $page) -and (-not (Test-Path $dst) -or (Get-FileHash $page).Hash -ne (Get-FileHash $dst).Hash)) {
      New-Item -ItemType Directory -Force (Split-Path $dst) | Out-Null
      Copy-Item $page $dst -Force; $changed = $true
    }
  }
  if ($changed) {
    git -C $Pages add api.json app/index.html app/privacy.html
    git -C $Pages commit -q -m ("web api {0}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm')) 2>&1 | Out-Null
    $pushed = $false
    for ($i = 0; $i -lt 4 -and -not $pushed; $i++) {
      git -C $Pages push -q origin gh-pages 2>&1 | Out-Null
      if ($LASTEXITCODE -eq 0) { $pushed = $true } else { Start-Sleep -Seconds (5 * [math]::Pow(2, $i)); git -C $Pages pull --rebase -q origin gh-pages 2>&1 | Out-Null }
    }
    if (-not $pushed) { throw "push to gh-pages failed" }
    Write-Log "published $url"
  } else {
    Write-Log "ok $url"
  }
} catch {
  Write-Log ("error " + $_.Exception.Message)
  exit 1
}
