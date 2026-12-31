$ErrorActionPreference = "Stop"
function Get-Distros([string]$mode) {
    $lines = wsl.exe --list $mode --quiet
    if ($LASTEXITCODE -ne 0) { throw "Cannot query WSL" }
    foreach ($line in $lines) {
        $name = ($line -replace "`0","").Trim()
        if ($name) { $name }
    }
}
Write-Host -ForegroundColor Cyan "Windows program directory: $PWD"
$allNames = @(Get-Distros "--all")
$running = @(Get-Distros "--running")
if (!$allNames.Count) { throw "No WSL distribution installed" }
for ($i=0; $i -lt $allNames.Count; $i++) {
    $state = if ($running -contains $allNames[$i]) {"Running"} else {"Stopped"}
    $color = if ($state -eq "Running") {"Green"} else {"Yellow"}
    Write-Host -ForegroundColor $color "$($i+1). $($allNames[$i]) [$state]"
}
$choice = Read-Host "Distribution number [1], Q to quit"
if ($choice -eq "q") { exit }
if (!$choice) { $choice = "1" }
if ($choice -notmatch '^[1-9][0-9]*$' -or [int]$choice -gt $allNames.Count) { throw "Invalid selection" }
$name = $allNames[([int]$choice - 1)]
if ($running -notcontains $name -and (Read-Host "Start $name now? [y/N]") -ne "y") { exit }
wsl.exe -d $name --exec python3 -B main.py
exit $LASTEXITCODE
