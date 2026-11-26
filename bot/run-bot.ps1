# Starts the FormVault bot hidden on Windows with secrets from the local vault (values never written to disk).
# Usage: pwsh -NoProfile -File run-bot.ps1 [-LogDir <dir>]   → prints the node PID
param([string]$LogDir = "C:\For Claude\contest-pm-logs")
Set-Location $PSScriptRoot
New-Item -ItemType Directory -Force $LogDir | Out-Null
$env:TELEGRAM_BOT_TOKEN = (secret get formvault-telegram-token FormVaultT3Bot | Out-String).Trim()
$env:T3N_API_KEY = (secret get t3n-api-key | Out-String).Trim()
if (-not $env:FORMVAULT_TENANT) { $env:FORMVAULT_TENANT = "did:t3n:1479a36d84e45766f91c1ebc6ed8c6d00355a874" }
if (-not $env:FORMVAULT_ORG) { $env:FORMVAULT_ORG = "did:t3n:669f396243dd3c370154d8d03f7c250332bbfe05" }
if (-not $env:T3N_ENV) { $env:T3N_ENV = "sandbox" }
if (-not $env:FORMVAULT_RELAY_URL) { $env:FORMVAULT_RELAY_URL = "https://script.google.com/macros/s/AKfycbycds-01bu7fQdBqRruoXq7Lqx_irAqorF9IgDBWrYQiddtluxjnT4FgR50oH_CHFUf/exec" }
$p = Start-Process node -ArgumentList "node_modules/tsx/dist/cli.mjs", "src/bot.ts" -WindowStyle Hidden -PassThru `
  -RedirectStandardOutput "$LogDir\fv.out.log" -RedirectStandardError "$LogDir\fv.err.log"
$p.Id
