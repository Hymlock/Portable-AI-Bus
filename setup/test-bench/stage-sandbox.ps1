[CmdletBinding()]
param([Parameter(Mandatory)][string]$SetupExe,[Parameter(Mandatory)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$ExpectedSha256,[Parameter(Mandatory)][string]$NodeExe,[Parameter(Mandatory)][string]$OutputParent,[switch]$Launch)
$ErrorActionPreference='Stop'
$setup=(Resolve-Path -LiteralPath $SetupExe).Path
$node=(Resolve-Path -LiteralPath $NodeExe).Path
if ([IO.Path]::GetExtension($setup) -ine '.exe' -or [IO.Path]::GetFileName($node) -ine 'node.exe') {throw 'Exact setup.exe and portable node.exe required.'}
if ((Get-FileHash -LiteralPath $setup).Hash -ine $ExpectedSha256) {throw 'Setup SHA-256 mismatch; not staged.'}
$parent=(Resolve-Path -LiteralPath $OutputParent).Path
$root=Join-Path $parent ('pab-sandbox-'+[Guid]::NewGuid().ToString('N'))
$inputDir=Join-Path $root 'read-only-input';$out=Join-Path $root 'results'
New-Item -ItemType Directory -Path $root,$inputDir,$out|Out-Null
Copy-Item -LiteralPath $setup -Destination (Join-Path $inputDir 'setup.exe')
Copy-Item -LiteralPath $node -Destination (Join-Path $inputDir 'node.exe')
foreach($name in @('guest.ps1','ui-smoke.cjs')){Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination $inputDir}
if ((Get-FileHash -LiteralPath (Join-Path $inputDir 'setup.exe')).Hash -ine $ExpectedSha256){throw 'Staged setup changed.'}
@{setupSha256=$ExpectedSha256.ToLowerInvariant();nodeSha256=(Get-FileHash -LiteralPath $node).Hash.ToLowerInvariant();purpose='disposable guest only'}|ConvertTo-Json|Set-Content -LiteralPath (Join-Path $inputDir 'manifest.json')
$escapedIn=[Security.SecurityElement]::Escape($inputDir);$escapedOut=[Security.SecurityElement]::Escape($out)
$wsb=Join-Path $root 'clean-test.wsb'
@"
<Configuration>
 <VGpu>Disable</VGpu><Networking>Enable</Networking><AudioInput>Disable</AudioInput><VideoInput>Disable</VideoInput><ClipboardRedirection>Disable</ClipboardRedirection><PrinterRedirection>Disable</PrinterRedirection>
 <MappedFolders><MappedFolder><HostFolder>$escapedIn</HostFolder><SandboxFolder>C:\PABBenchInput</SandboxFolder><ReadOnly>true</ReadOnly></MappedFolder><MappedFolder><HostFolder>$escapedOut</HostFolder><SandboxFolder>C:\PABBenchResult</SandboxFolder><ReadOnly>false</ReadOnly></MappedFolder></MappedFolders>
 <LogonCommand><Command>powershell.exe -NoLogo -NoProfile -ExecutionPolicy RemoteSigned -File C:\PABBenchInput\guest.ps1 -InputDir C:\PABBenchInput -ResultDir C:\PABBenchResult</Command></LogonCommand>
</Configuration>
"@ | Set-Content -LiteralPath $wsb -Encoding UTF8
if ($Launch) {$sandbox=(Get-Command WindowsSandbox.exe -ErrorAction Stop).Source; Start-Process -FilePath $sandbox -ArgumentList ('"'+$wsb+'"') -WindowStyle Hidden; 'Sandbox launch requested; only a guest receipt proves success.'}
[pscustomobject]@{configuration=$wsb;results=$out;setupSha256=$ExpectedSha256}
