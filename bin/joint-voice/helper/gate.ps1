# Silences or opens the speaker sound of chosen programs, one command per line on stdin:
#   silence <key>   open <key>   level <key>   running <key>   quit        key: a process id, or a program's name without .exe
# Answers: ok (seen to be so), none (the program has no sound entry now), heard (should be silent, but the user opened it),
# left alone (the user muted it), failed (could not be done or checked).
# running only looks: yes, gone, or unsure (it can't be told which program is meant).
# On its own it may say: note broken <key> (the repeated check keeps failing) or note unclear <key> (a mute that may be ours or the user's).
# Everything is put back when this ends. A small guard does it if this is killed. It also ends this if it is stuck for
# 8 seconds, or is still here 5 seconds after the program that started it (-Parent) is gone. It must be ready before
# anything is silenced, and keeps trying while a silenced
# program is closed or its speaker is gone. If the guard is gone too, as after a restart of the PC, the next start takes over.
# -Restore: only that. It opens what earlier runs left silenced, tries for 3 seconds and ends. It silences nothing. Prints: opened <key>
param([string]$Dir = (Join-Path $env:TEMP 'voice-bridge'), [int]$Watch = 0, [int]$Parent = 0, [switch]$Restore)
Add-Type -Path (Join-Path $PSScriptRoot 'Gate.cs') -ReferencedAssemblies System.Core
$null = New-Item -ItemType Directory -Force $Dir
if ($Watch) { $g = Get-Process -Id $Watch -ErrorAction SilentlyContinue; $h = if ($Parent) { Get-Process -Id $Parent -ErrorAction SilentlyContinue }; $beat = $null; $still = 0; $lost = 0
    if ($g) { $null = $g.Handle }; if ($h) { $null = $h.Handle; if ($g -and $h.StartTime -gt $g.StartTime) { $h = $null } } # held from here on, so their numbers can't come to mean other programs
    try { $beat = [Threading.EventWaitHandle]::OpenExisting("Local\voice-bridge-beat-$Watch"); $null = [Threading.EventWaitHandle]::OpenExisting("Local\voice-bridge-guard-$Watch").Set() } catch {}
    while ($g -and -not $g.WaitForExit(300)) { if ($beat -and -not $beat.WaitOne(0)) { $still++ } else { $still = 0 }; if ($Parent -and (-not $h -or $h.HasExited)) { $lost++ }
        if ($still -ge 27 -or $lost -ge 17) { try { $g.Kill() } catch {} } }
    while ($true) { try { if ([Gate]::Recover((Join-Path $Dir "$Watch.txt"), $true)) { exit } } catch {}; Start-Sleep -Milliseconds 700 } }
$old = @(foreach ($f in Get-ChildItem $Dir -Filter *.txt) { $p = Get-Process -Id ([int]$f.BaseName) -ErrorAction SilentlyContinue; if (-not $p -or $p.StartTime -gt $f.LastWriteTime) { $f.FullName } })
if ($Restore) { for ($i = 0; $i -lt 10 -and $old; $i++) { if ($i) { Start-Sleep -Milliseconds 300 }; $old = @($old | Where-Object { $done = $false; try { $done = [Gate]::Recover($_, $false) } catch {}; -not $done }) }; [Gate]::Opened | ForEach-Object { "opened $_" }; exit }
$ready = New-Object Threading.EventWaitHandle($false, 'AutoReset', "Local\voice-bridge-guard-$PID"); [Gate]::Beat = New-Object Threading.EventWaitHandle($false, 'AutoReset', "Local\voice-bridge-beat-$PID")
$guard = Start-Process powershell -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"", '-Dir', "`"$Dir`"", '-Watch', $PID, '-Parent', $Parent -PassThru -WindowStyle Hidden
if (-not $ready.WaitOne(20000)) { try { $guard.Kill() } catch {}; exit 1 } # no guard, no silencing
# The first look remembers the program: this user's session, its file, and its main process with the time that one started. Other programs with the same name don't count.
# When it has ended, only a newer start of the same file counts as the program again, never what was left over from before.
$main = @{}; $session = (Get-Process -Id $PID).SessionId
function Get-Running($k) { $byId = $k -match '^\d+$'; $m = $main[$k]
    if (-not $m) { $all = @(if ($byId) { Get-Process -Id ([int]$k) -ErrorAction SilentlyContinue } else { Get-Process -Name $k -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq $session -and $_.Path } })
        $files = @($all.Path | Sort-Object -Unique); if ($files.Count -gt 1) { $files = @(($all | Where-Object { $_.MainWindowHandle -ne 0 }).Path | Sort-Object -Unique) }; if ($files.Count -ne 1) { return 'unsure' }
        $p = $all | Where-Object { $_.Path -eq $files[0] } | Sort-Object StartTime | Select-Object -First 1; $main[$k] = @{ Id = $p.Id; Start = $p.StartTime; File = $files[0]; Seen = Get-Date }; return 'yes' }
    $now = Get-Date; $p = Get-Process -Id $m.Id -ErrorAction SilentlyContinue; if ($p -and -not $p.HasExited -and $p.StartTime -eq $m.Start) { $m.Seen = $now; return 'yes' }; if ($byId) { return 'gone' }
    $p = Get-Process -Name $k -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq $session -and $_.Path -eq $m.File -and $_.StartTime -gt $m.Seen } | Sort-Object StartTime | Select-Object -First 1
    if ($p) { $m.Id = $p.Id; $m.Start = $p.StartTime; $m.Seen = $now; 'yes' } else { 'gone' } }
function Reply($t) { [Console]::Out.WriteLine($t); [Console]::Out.Flush() }
try { [Gate]::Start((Join-Path $Dir "$PID.txt"), [string[]]$old); Reply "ready $($guard.Id)"
    while ($null -ne ($l = [Console]::In.ReadLine())) { $c, $k = $l.Split(' ', 2); if ($c -eq 'quit') { break }
        $r = try { switch ($c) { 'silence' { [Gate]::Want($k, $true) } 'open' { [Gate]::Want($k, $false) } 'level' { [Gate]::Level($k) } 'running' { Get-Running $k } default { 'unknown' } } } catch { 'failed' }
        Reply "$c $k $r" } } finally { $left = [Gate]::End(); Reply "end $left" }
