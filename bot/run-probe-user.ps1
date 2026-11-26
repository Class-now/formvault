# Runs src/dev-probe-user.ts hidden (one email OTP; write the code to $env:TEMP\fv-otp.txt). Usage: pwsh -File run-probe-user.ps1 -Email x -FormUrl y
param([string]$Email, [string]$FormUrl, [string]$Log = "C:\For Claude\contest-pm-logs\fv-probe.log")
Set-Location $PSScriptRoot
$env:T3N_API_KEY = (secret get t3n-api-key | Out-String).Trim()
$env:FORMVAULT_TENANT = "did:t3n:1479a36d84e45766f91c1ebc6ed8c6d00355a874"
$env:FORMVAULT_ORG = "did:t3n:669f396243dd3c370154d8d03f7c250332bbfe05"
$env:T3N_ENV = "sandbox"
if (-not $env:FORMVAULT_RELAY_URL) { $env:FORMVAULT_RELAY_URL = "https://script.google.com/macros/s/AKfycbycds-01bu7fQdBqRruoXq7Lqx_irAqorF9IgDBWrYQiddtluxjnT4FgR50oH_CHFUf/exec" }
$env:PROBE_EMAIL = $Email
$env:PROBE_FORM_URL = $FormUrl
$p = Start-Process node -ArgumentList "node_modules/tsx/dist/cli.mjs", "src/dev-probe-user.ts" -WindowStyle Hidden -PassThru `
  -RedirectStandardOutput $Log -RedirectStandardError "$Log.err"
$p.Id
