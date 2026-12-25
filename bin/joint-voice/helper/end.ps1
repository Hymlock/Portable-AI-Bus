# Ends one helper by force, and only that one. A process id alone is never enough, because Windows gives old ones out again:
# the process must also have started at exactly the time that was written down, and be node.
#   end.ps1 -Id <process>                  prints when it started
#   end.ps1 -Id <process> -Born <time>     prints ended, refused (another process), gone, or unsure (couldn't be looked at; nothing was done)
param([int]$Id, [long]$Born = 0)
$p = Get-Process -Id $Id -ErrorAction SilentlyContinue; if (-not $p) { 'gone'; exit }
try { $null = $p.Handle; $t = $p.StartTime.ToFileTimeUtc() } catch { 'unsure'; exit } # the open handle keeps it the same process until the end of this script
if (-not $Born) { "$t"; exit }
if ($t -ne $Born -or $p.ProcessName -ne 'node') { 'refused'; exit }
try { $p.Kill(); if ($p.WaitForExit(3000)) { 'ended' } else { 'unsure' } } catch { 'unsure' }
