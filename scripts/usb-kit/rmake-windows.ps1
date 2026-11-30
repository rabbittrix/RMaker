# RMake USB kit launcher (Windows). Started by RMake-Windows.cmd.
#   RMake-Windows.cmd                       interactive menu
#   RMake-Windows.cmd doctor [C:\proj]      detect the tools this machine has and the project needs
#   RMake-Windows.cmd scan                  list compilers/toolchains found
#   RMake-Windows.cmd check   C:\proj       fast checks (doctor first). Read-only, no AI
#   RMake-Windows.cmd fix     C:\proj       checks, then AI fix OPTIONS; you choose which to apply, if any
#   RMake-Windows.cmd apply   C:\proj [--option N]   apply a verified fix you already reviewed
#   RMake-Windows.cmd package C:\proj       full pipeline + release bundle (only if READY)
param(
  [Parameter(Position = 0)][string]$Action = 'menu',
  [Parameter(Position = 1)][string]$Project = '',
  [Parameter(ValueFromRemainingArguments = $true)][string[]]$Extra = @()
)
$ErrorActionPreference = 'Stop'
$Here = Split-Path -Parent $MyInvocation.MyCommand.Path
$rel = 'bin/windows-x86_64/rmake-ci.exe'
$src = Join-Path $Here ($rel -replace '/', '\')

if (-not (Test-Path $src)) { Write-Host "Missing $rel in this kit." -ForegroundColor Red; exit 2 }

# Integrity: catches a corrupted copy. It does NOT protect against someone replacing both
# the binary and SHA256SUMS on the stick; verify the release checksums on GitHub for that.
$sums = Join-Path $Here 'SHA256SUMS'
if (Test-Path $sums) {
  $line = Get-Content $sums | Where-Object { $_.EndsWith($rel) } | Select-Object -First 1
  if (-not $line) { Write-Host "SHA256SUMS has no entry for $rel. The kit is incomplete." -ForegroundColor Red; exit 2 }
  $want = ($line -split '\s+')[0].ToLower()
  $got = (Get-FileHash -Algorithm SHA256 $src).Hash.ToLower()
  if ($want -ne $got) { Write-Host "Checksum mismatch for $rel. The kit is corrupted." -ForegroundColor Red; exit 2 }
}

if ($Action -eq 'menu') {
  Write-Host ''
  Write-Host 'RMake USB kit' -ForegroundColor Cyan
  Write-Host '  1) doctor   detect the tools this machine has / the project needs'
  Write-Host '  2) scan     list compilers and toolchains found'
  Write-Host '  3) check    fast checks on a project (read-only)'
  Write-Host '  4) fix      checks + AI fix options; you choose what to apply'
  Write-Host '  5) package  full pipeline + release bundle'
  $pick = Read-Host 'Choose 1-5'
  $Action = @{ '1' = 'doctor'; '2' = 'scan'; '3' = 'check'; '4' = 'fix'; '5' = 'package' }[$pick]
  if (-not $Action) { Write-Host 'Nothing chosen.'; exit 2 }
}

if ($Action -notin @('doctor', 'scan', 'check', 'fix', 'apply', 'package')) {
  Write-Host "Unknown action '$Action'. Use: doctor, scan, check, fix, apply, package." -ForegroundColor Red
  exit 2
}

$needsProject = $Action -in @('check', 'fix', 'apply', 'package')
if ($Project.StartsWith('--')) { $Extra = @($Project) + $Extra; $Project = '' }
if ($needsProject -and -not $Project) {
  $Project = Read-Host 'Project folder (Enter = current folder)'
  if (-not $Project) { $Project = (Get-Location).Path }
}
if ($Project) {
  if (-not (Test-Path $Project -PathType Container)) { Write-Host "Not a folder: $Project" -ForegroundColor Red; exit 2 }
  $Project = (Resolve-Path $Project).Path
  if ($needsProject -and $Action -ne 'apply' -and -not (Test-Path (Join-Path $Project 'rmake.pipeline.json'))) {
    Write-Host "No rmake.pipeline.json in $Project. This project has not been set up for RMake." -ForegroundColor Yellow
    exit 2
  }
}
$extra = ($Extra | ForEach-Object { '"' + $_ + '"' }) -join ' '

# Run a temp copy (the stick may be read-only or mounted noexec), and keep a log on the stick.
$work = Join-Path $env:TEMP ('rmake-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work | Out-Null
$exe = Join-Path $work 'rmake-ci.exe'
Copy-Item $src $exe

$log = $null
try {
  $logDir = Join-Path $Here 'reports'
  New-Item -ItemType Directory -Force -Path $logDir | Out-Null
  $log = Join-Path $logDir ((Get-Date -Format 'yyyyMMdd-HHmmss') + "-$env:COMPUTERNAME-$Action.txt")
} catch { $log = $null }

$script:rc = 0
$script:n = 0
function Invoke-CI([string]$argLine) {
  $script:n++
  $bat = Join-Path $work "run$($script:n).cmd"
  Set-Content -Path $bat -Encoding ASCII -Value "@echo off`r`n`"$exe`" $argLine 2>&1"
  if ($log) { cmd.exe /d /c $bat | Tee-Object -FilePath $log -Append | Out-Host } else { cmd.exe /d /c $bat | Out-Host }
  $script:rc = $LASTEXITCODE
}

try {
  # Always look at the machine first: what is missing is cheaper to hear now than as a mid-pipeline failure.
  if ($Action -in @('check', 'fix', 'package')) {
    Invoke-CI "doctor --project `"$Project`""
    if ($script:rc -ne 0) {
      Write-Host ''
      Write-Host 'Stopped: this machine is missing something the project needs (see "to fix" above).' -ForegroundColor Yellow
      Write-Host 'Nothing was installed or changed. Install what you agree to, then run this again.'
      exit $script:rc
    }
  }

  switch ($Action) {
    'doctor'  { if ($Project) { Invoke-CI "doctor --project `"$Project`" $extra" } else { Invoke-CI 'doctor' } }
    'scan'    { Invoke-CI 'scan' }
    'check'   { Invoke-CI "preflight --project `"$Project`" --no-agent $extra" }
    'apply'   { Invoke-CI "preflight-apply --project `"$Project`" $extra" }
    'package' { Invoke-CI "run --project `"$Project`" --release $extra" }
    'fix' {
      Invoke-CI "preflight --project `"$Project`" --agent $extra"
      if ($script:rc -eq 3) {
        # rmake-ci found one or more VERIFIED fixes and has printed them, best first. Nothing is changed yet.
        $answer = $env:RMAKE_KIT_ANSWER   # lets a script pre-answer; normally unset, and we ask
        $interactive = [Environment]::UserInteractive -and -not [Console]::IsInputRedirected
        if (-not $answer -and $interactive) {
          Write-Host ''
          $answer = Read-Host 'Apply which option? (a number to apply it, or just Enter to apply nothing)'
        }
        if ($answer -match '^\d+$') {
          Invoke-CI "preflight-apply --project `"$Project`" --option $answer"
          if ($script:rc -eq 0) {
            Write-Host ''
            Write-Host 'Applied. Re-checking the real project to confirm...' -ForegroundColor Cyan
            Invoke-CI "preflight --project `"$Project`" --no-agent"
          }
        } else {
          Write-Host ''
          Write-Host 'Nothing was applied. To apply later:  RMake-Windows.cmd apply <project> --option N' -ForegroundColor Yellow
        }
      }
    }
  }
} finally {
  Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue
}

Write-Host ''
if ($log) { Write-Host "Log saved to: $log" }
exit $script:rc
