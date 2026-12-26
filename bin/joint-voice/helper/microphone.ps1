# The guided setup of a virtual microphone (see "microphone" in joint-voice.js). Every answer is one line of JSON.
#   microphone.ps1 -Do look                 which virtual microphones there are, and which programs record from them now
#   microphone.ps1 -Do try -Name <speaker side>        a short tone through it, which nobody hears
#   microphone.ps1 -Do install              VB-CABLE from the package beside this folder. Windows asks for the yes of an administrator
param([Parameter(Mandatory)][ValidateSet('look', 'try', 'install')][string]$Do, [string]$Name = '')
$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'; [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
function Answer($o) { [Console]::Out.WriteLine((ConvertTo-Json -InputObject $o -Compress -Depth 5)) }
trap { Answer @{ ok = $false; why = $_.Exception.Message }; exit 1 }
Add-Type -Path (Join-Path $PSScriptRoot 'Pass.cs'), (Join-Path $PSScriptRoot 'PassFiles.cs'), (Join-Path $PSScriptRoot 'Setup.cs') -ReferencedAssemblies System
function Get-Users($id) { @([Mics]::Uses($id) | Where-Object { $_.Active -and $_.Pid } | ForEach-Object { (Get-Process -Id $_.Pid -ErrorAction SilentlyContinue).ProcessName } | Where-Object { $_ } | Sort-Object -Unique) }
if ($Do -eq 'look') { Answer @{ ok = $true; found = @([VirtualMic]::List() | ForEach-Object { @{ speaker = $_.Speaker; microphone = $_.Microphone; usedBy = @(Get-Users $_.MicrophoneId) } }) }; exit }
if ($Do -eq 'try') {
  $p = @([VirtualMic]::List() | Where-Object { $_.Speaker -eq $Name })[0]; if (-not $p) { throw "There is no virtual microphone with the speaker side $Name." }
  $used = @(Get-Users $p.MicrophoneId); if ($used) { Answer @{ ok = $false; usedBy = $used; why = 'A program records from it now, and would hear the tone.' }; exit }
  $r = [VirtualMic]::Try($p) # the volumes of a device that was here before are the user's own, and stay as they are
  if (-not $r) { Answer @{ ok = $false; why = 'Nothing came out on the other side.' }; exit }
  Answer @{ ok = ($r[0] -ge -12 -and $r[1] -le 250); quieter = [math]::Round(-$r[0], 1); later = [math]::Round($r[1]); speaker = $p.Speaker; microphone = $p.Microphone; why = $(if ($r[0] -lt -12) { 'The voice would come out much too quietly. The volume of this device may be turned down in Windows, under Settings, System, Sound.' } elseif ($r[1] -gt 250) { 'The voice would come out too late.' } else { '' }) }; exit
}
# install
if ([VirtualMic]::List() | Where-Object { $_.Speaker -like '*(VB-Audio Virtual Cable)' }) { Answer @{ ok = $true; already = $true }; exit }
if (-not [Environment]::Is64BitOperatingSystem) { throw 'This needs a 64-bit Windows.' }
$zip = Join-Path (Split-Path $PSScriptRoot) 'vbcable\VBCABLE_Driver_Pack46.zip'; if ((Get-FileHash $zip -Algorithm SHA256).Hash -ne 'BC44E8974191A5A2427D6C979E2DAB08DBB09925F3F435DFA2F0BA3E45B6EB90') { throw 'The VB-CABLE package is not the one from VB-Audio. Nothing was installed.' }
$dir = Join-Path $env:TEMP ('vbcable-' + [guid]::NewGuid().ToString('N')); $was = [VirtualMic]::Defaults()
try {
  Expand-Archive -LiteralPath $zip -DestinationPath $dir; $exe = Join-Path $dir 'VBCABLE_Setup_x64.exe'; $s = Get-AuthenticodeSignature -LiteralPath $exe
  if ($s.Status -ne 'Valid' -or $s.SignerCertificate.Subject -notmatch 'BUREL VINCENT|VINCENT BUREL') { throw 'The signature of VB-Audio could not be confirmed. Nothing was installed.' }
  try { $p = Start-Process $exe -ArgumentList '-i', '-h' -WorkingDirectory $dir -Verb RunAs -PassThru } catch { throw 'Windows was not given the yes. Nothing was installed.' }
  $there = $null; for ($i = 0; $i -lt 480 -and -not ($there -and $p.HasExited); $i++) { Start-Sleep -Milliseconds 250; $null = [VirtualMic]::Back($was); $there = @([VirtualMic]::List() | Where-Object { $_.Speaker -like '*(VB-Audio Virtual Cable)' })[0]; if ($p.HasExited -and $i -gt 120 -and -not $there) { break } }
  # Windows makes a new device the default one, sometimes only a few seconds later.
  for ($i = 0; $i -lt 32; $i++) { Start-Sleep -Milliseconds 250; $same = [VirtualMic]::Back($was) }
  if (-not $there) { Answer @{ ok = $false; restart = $true; why = 'VB-CABLE is not there yet. Restart Windows, then look again.' }; exit }
  [VirtualMic]::Full($there); Answer @{ ok = $true; speaker = $there.Speaker; microphone = $there.Microphone; defaultsKept = $same }
} finally { Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue }
