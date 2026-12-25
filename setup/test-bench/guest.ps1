[CmdletBinding()]
param([Parameter(Mandatory)][string]$InputDir,[Parameter(Mandatory)][string]$ResultDir)
$ErrorActionPreference='Stop'
# Refuse a host, a self-hosted runner, or an arbitrary manually copied directory. A guest is sacrificial.
$isSandbox=$env:USERNAME -eq 'WDAGUtilityAccount' -and $InputDir -ieq 'C:\PABBenchInput' -and $ResultDir -ieq 'C:\PABBenchResult'
$isHosted=$env:GITHUB_ACTIONS -eq 'true' -and $env:RUNNER_ENVIRONMENT -eq 'github-hosted' -and $env:RUNNER_OS -eq 'Windows'
if (!$isSandbox -and !$isHosted) {throw 'Refusing to run real setup on a non-disposable Windows guest.'}
$manifest=Get-Content -LiteralPath (Join-Path $InputDir 'manifest.json') -Raw|ConvertFrom-Json
$setup=Join-Path $InputDir 'setup.exe';$node=Join-Path $InputDir 'node.exe'
if ((Get-FileHash -LiteralPath $setup).Hash -ine $manifest.setupSha256 -or (Get-FileHash -LiteralPath $node).Hash -ine $manifest.nodeSha256) {throw 'Input artifact integrity failed.'}
# Only child-process PATH, no machine/user PATH modifications. This exercises bus-only install with known preexisting Node.
$env:PATH="$InputDir;$env:PATH"
$env:PAB_BENCH_GUEST=if($isSandbox){'sandbox'}else{'github-hosted'}
try { & $node (Join-Path $InputDir 'ui-smoke.cjs') $setup $ResultDir *> (Join-Path $ResultDir 'guest.log'); $code=$LASTEXITCODE } catch { $_|Out-String|Set-Content -LiteralPath (Join-Path $ResultDir 'guest-error.txt'); $code=1 }
@{exitCode=$code;environment=$env:PAB_BENCH_GUEST;checked=(Get-Date).ToUniversalTime().ToString('o')}|ConvertTo-Json|Set-Content -LiteralPath (Join-Path $ResultDir 'guest-exit.json')
exit $code
