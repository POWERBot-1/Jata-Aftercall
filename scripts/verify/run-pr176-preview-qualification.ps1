<#
.SYNOPSIS
  JATA AFTERCALL — Reproducible Windows PowerShell Live Preview Qualification Runner (Draft PR #176)

.DESCRIPTION
  Executes isolated Preview-only qualification against the live Vercel Preview deployment built from
  commit 08aead007316d3fb38c484ca6ddb2c133279f9bd and the dedicated Neon Preview branch
  `preview-pr176-6d09dfb0`.

  STRICT SAFETY & SECRET HYGIENE:
  - Hard-refuses any production domain (jataaftercall.co.ke) or enrolled production Neon fingerprint.
  - Hard-refuses database name `neondb` or a pooled `DIRECT_URL` (-pooler).
  - Reads all credentials via SecureString prompt (never CLI args, never echoed, never logged).
  - Clears all secret environment variables in `finally {}`.

.EXAMPLE
  # Step A: Generate a fresh 256-bit Preview-only AUTH_SECRET / NEXTAUTH_SECRET directly to clipboard
  .\scripts\verify\run-pr176-preview-qualification.ps1 -GeneratePreviewAuthSecret

.EXAMPLE
  # Step B: Run full live Preview qualification (8 gates + Desktop/Mobile screenshots + report)
  .\scripts\verify\run-pr176-preview-qualification.ps1
#>

[CmdletBinding()]
param(
  [switch]$GeneratePreviewAuthSecret,
  [string]$PreviewBaseUrl = "https://jata-aftercall-git-arena-6d09dfb0-jata-aftercall-powerbot-1.vercel.app",
  [string]$ExpectedCommitSha = "08aead007316d3fb38c484ca6ddb2c133279f9bd",
  [string]$BrowserPath = ""
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$EnrolledProductionFingerprint = "3439ca4ed940f77fde4d30f94a8873dc02ccf3daa1baec900804857450f3e8d5"

function ConvertFrom-SecureStringPlain([Security.SecureString]$Secure) {
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Secure)
  try {
    return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
  } finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  }
}

function Get-NeonTargetInfo([string]$RawUrl) {
  $uri = [System.Uri]$RawUrl
  $hostNorm = $uri.Host.Trim().ToLowerInvariant().TrimEnd(".")
  $dbName = $uri.AbsolutePath.TrimStart("/").Trim()
  $payload = "$hostNorm|$dbName"
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try {
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($payload)
    $hashBytes = $sha.ComputeHash($bytes)
    $hex = -join ($hashBytes | ForEach-Object { $_.ToString("x2") })
  } finally {
    $sha.Dispose()
  }
  return [PSCustomObject]@{
    Host        = $hostNorm
    Database    = $dbName
    Fingerprint = $hex
  }
}

function Find-WindowsChromium([string]$OverridePath) {
  if ($OverridePath -and (Test-Path $OverridePath)) {
    return (Resolve-Path $OverridePath).Path
  }
  $candidates = @(
    "$env:ProgramFiles (x86)\Microsoft\Edge\Application\msedge.exe",
    "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
    "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
    "$env:ProgramFiles (x86)\Google\Chrome\Application\chrome.exe",
    "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
  )
  foreach ($path in $candidates) {
    if ($path -and (Test-Path $path)) { return $path }
  }
  throw "FAIL-CLOSED: Neither Microsoft Edge nor Google Chrome was found. Pass -BrowserPath '<path-to-chrome-or-msedge.exe>'."
}

# ---------------------------------------------------------------------------
# Mode 1: Generate Fresh 256-bit Preview-Only AUTH_SECRET (Zero Exposure)
# ---------------------------------------------------------------------------
if ($GeneratePreviewAuthSecret) {
  $bytes = New-Object byte[] 32
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  try {
    $rng.GetBytes($bytes)
  } finally {
    $rng.Dispose()
  }
  $hexSecret = -join ($bytes | ForEach-Object { $_.ToString("x2") })
  Set-Clipboard -Value $hexSecret
  $hexSecret = $null
  [Array]::Clear($bytes, 0, $bytes.Length)

  Write-Host "[OK] Fresh 256-bit (64-hex-char) Preview-only secret copied to Windows clipboard (NOT printed or saved)." -ForegroundColor Green
  Write-Host "Next steps:"
  Write-Host "  1. Paste into Vercel -> Project 'jata-aftercall' -> Settings -> Environment Variables:"
  Write-Host "     - Key: AUTH_SECRET     | Type: Sensitive | Env: Preview | Git Branch: arena/6d09dfb0-jata-aftercall"
  Write-Host "     - Key: NEXTAUTH_SECRET | Type: Sensitive | Env: Preview | Git Branch: arena/6d09dfb0-jata-aftercall"
  Write-Host "  2. Clear clipboard when done: Set-Clipboard -Value ''"
  exit 0
}

# ---------------------------------------------------------------------------
# Mode 2: Full Live Preview Qualification (Fail-Closed Pre-Flight)
# ---------------------------------------------------------------------------
Write-Host "=== JATA AFTERCALL — PR #176 Live Isolated Preview Qualification ===" -ForegroundColor Cyan

# 1. Verify git HEAD matches exact Preview build commit
$currentSha = (git rev-parse HEAD).Trim()
if ($currentSha -ne $ExpectedCommitSha) {
  throw "FAIL-CLOSED: Local HEAD '$currentSha' does not match required Preview commit '$ExpectedCommitSha'. Checkout commit $ExpectedCommitSha first."
}
Write-Host "[OK] Local commit matches exact Preview build SHA: $currentSha" -ForegroundColor Green

# 2. Verify Preview origin (fail-closed against production domain)
$baseUri = [System.Uri]$PreviewBaseUrl.TrimEnd("/")
if ($baseUri.Scheme -ne "https" -or $baseUri.Host.ToLowerInvariant().Contains("jataaftercall.co.ke") -or -not $baseUri.Host.ToLowerInvariant().EndsWith(".vercel.app")) {
  throw "FAIL-CLOSED: Refusing non-preview URL '$PreviewBaseUrl'. Must be an isolated https://*.vercel.app Preview deployment."
}
Write-Host "[OK] Target Preview origin verified (non-production): $($baseUri.AbsoluteUri.TrimEnd('/'))" -ForegroundColor Green

# 3. Locate Chromium/Edge
$resolvedBrowser = Find-WindowsChromium $BrowserPath
Write-Host "[OK] Chromium browser located: $resolvedBrowser" -ForegroundColor Green

# 4. Securely prompt for Preview-only credentials (never echoed, never in CLI history)
Write-Host ""
Write-Host "Enter Preview-only credentials for Neon branch 'preview-pr176-6d09dfb0' (masked input, never logged):" -ForegroundColor Yellow
$secDbUrl     = Read-Host "  1) Preview DATABASE_URL (pooled, -pooler host, non-neondb)" -AsSecureString
$secDirectUrl = Read-Host "  2) Preview DIRECT_URL   (unpooled, NO -pooler, non-neondb)" -AsSecureString
$secBypass    = Read-Host "  3) Vercel Deployment Protection Bypass secret (or Enter if disabled)" -AsSecureString

$plainDbUrl     = ConvertFrom-SecureStringPlain $secDbUrl
$plainDirectUrl = ConvertFrom-SecureStringPlain $secDirectUrl
$plainBypass    = ConvertFrom-SecureStringPlain $secBypass

try {
  # 5. Fail-closed Neon Production Fingerprint Guard
  $pooledInfo = Get-NeonTargetInfo $plainDbUrl
  $directInfo = Get-NeonTargetInfo $plainDirectUrl

  foreach ($t in @($pooledInfo, $directInfo)) {
    if ($t.Fingerprint -eq $EnrolledProductionFingerprint) {
      throw "FAIL-CLOSED: Refusing enrolled Production Neon database fingerprint! Aborting immediately."
    }
    if ($t.Database.ToLowerInvariant() -eq "neondb") {
      throw "FAIL-CLOSED: Refusing database name 'neondb'. Use dedicated Preview database (e.g. 'jata_preview_pr176')."
    }
  }
  if ($directInfo.Host.Contains("-pooler")) {
    throw "FAIL-CLOSED: Preview DIRECT_URL must be the unpooled Neon endpoint (without '-pooler')."
  }
  Write-Host "[OK] Preview database guard PASSED (non-production db='$($pooledInfo.Database)', unpooled DIRECT_URL verified)." -ForegroundColor Green

  # 6. Prepare output directory (secret-free)
  $stamp = (Get-Date).ToUniversalTime().ToString("yyyyMMdd-HHmmss")
  $outDir = Join-Path (Get-Location) "docs\verification\pr176-live-preview-$stamp"
  New-Item -ItemType Directory -Path $outDir -Force | Out-Null

  # Export strictly into child process environment (wiped in finally {})
  $env:PREVIEW_BASE_URL          = $baseUri.AbsoluteUri.TrimEnd("/")
  $env:DATABASE_URL              = $plainDbUrl
  $env:DIRECT_URL                = $plainDirectUrl
  $env:VERCEL_PROTECTION_BYPASS  = $plainBypass
  $env:QUAL_BROWSER_PATH         = $resolvedBrowser
  $env:QUAL_OUT_DIR              = $outDir

  # 7. Verify Prisma Migration Status (Schema Version 76) against isolated Preview Neon DB
  Write-Host ""
  Write-Host "[STEP 1/2] Checking Prisma migration status on isolated Preview Neon branch..." -ForegroundColor Cyan
  $migrateOut = & npx prisma migrate status 2>&1 | Out-String
  $migrateExit = $LASTEXITCODE
  # Scrub any potential hostnames/URLs before printing or saving
  $scrubbedMigrate = [regex]::Replace($migrateOut, "postgres(ql)?://\S+", "postgresql://[REDACTED]")
  Set-Content -Path (Join-Path $outDir "prisma-migrate-status.txt") -Value $scrubbedMigrate
  Write-Host $scrubbedMigrate
  if ($migrateExit -ne 0 -or $scrubbedMigrate -notmatch "Database schema is up to date") {
    throw "FAIL-CLOSED: Prisma migration status is NOT up to date on Preview Neon branch (exit=$migrateExit)."
  }
  Write-Host "[OK] Prisma migration status verified up to date on Preview Neon branch." -ForegroundColor Green

  # 8. Execute full 8-gate Live Preview Qualification Suite (Real Chromium Desktop + Mobile)
  Write-Host ""
  Write-Host "[STEP 2/2] Running 8-gate Live Preview Qualification Harness (Desktop 1440x900 + Mobile 390x844)..." -ForegroundColor Cyan
  & npx tsx scripts/verify/pr176-preview-qualification.ts
  $qualExit = $LASTEXITCODE

  Write-Host ""
  Write-Host "Artifacts saved in: $outDir" -ForegroundColor Cyan
  Write-Host "  - PREVIEW-QUALIFICATION-REPORT.md"
  Write-Host "  - preview-qualification-results.json"
  Write-Host "  - prisma-migrate-status.txt"
  Write-Host "  - *.png (Desktop 1440x900 & Mobile 390x844 screenshots)"

  if ($qualExit -ne 0) {
    Write-Host "[RESULT] Preview qualification exited with failures (code $qualExit). Inspect PREVIEW-QUALIFICATION-REPORT.md." -ForegroundColor Red
    exit $qualExit
  }
  Write-Host "[RESULT] ALL 8 LIVE PREVIEW QUALIFICATION GATES PASSED." -ForegroundColor Green
} finally {
  # Wipe every credential from environment & memory unconditionally
  Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue
  Remove-Item Env:DIRECT_URL -ErrorAction SilentlyContinue
  Remove-Item Env:VERCEL_PROTECTION_BYPASS -ErrorAction SilentlyContinue
  Remove-Item Env:PREVIEW_BASE_URL -ErrorAction SilentlyContinue
  Remove-Item Env:QUAL_BROWSER_PATH -ErrorAction SilentlyContinue
  Remove-Item Env:QUAL_OUT_DIR -ErrorAction SilentlyContinue
  $plainDbUrl = $null
  $plainDirectUrl = $null
  $plainBypass = $null
  [GC]::Collect()
}
