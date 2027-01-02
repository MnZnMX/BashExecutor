# Run in a disposable Windows test account with no existing BashExecutor install.
# No shortcuts, GUI launches, /DELETEAPPDATA or changes to the user's library.
param([string]$Previous = "2.0.0-alpha.15")
$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
$version = (Get-Content -Raw -Encoding UTF8 "$PSScriptRoot/src-tauri/tauri.conf.json" | ConvertFrom-Json).version
$uninstallKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\BashExecutor'
$metadata = @('HKCU:\Software\github\BashExecutor','HKCU:\Software\MnZnMX\BashExecutor')
$target = Join-Path $PSScriptRoot ("src-tauri\target\安装 测试 " + [Guid]::NewGuid().ToString('N'))
$exe = Join-Path $target 'bash-executor.exe'
$uninstaller = Join-Path $target 'uninstall.exe'
function Assert-NoInstall {
    foreach ($item in @($uninstallKey,($uninstallKey.Replace('HKCU:', 'HKLM:')), "$env:LOCALAPPDATA\BashExecutor") + $metadata) {
        if (Test-Path -LiteralPath $item) { throw "Existing installation metadata: $item" }
    }
    if (Get-Process -Name bash-executor,BashExecutor-Preview -ErrorAction SilentlyContinue) { throw 'Close existing app first' }
    if ((Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -ErrorAction SilentlyContinue).PSObject.Properties.Name -contains 'BashExecutor') { throw 'Existing startup item' }
    foreach ($folder in @('Programs','DesktopDirectory')) {
        if (Test-Path -LiteralPath (Join-Path ([Environment]::GetFolderPath($folder)) "BashExecutor.lnk")) { throw 'Existing shortcut' }
    }
}
function Get-VerifiedSetup([string]$v) {
    if ($v -notmatch '^\d+\.\d+\.\d+(-[a-z]+\.\d+)?$') {throw "Version: $v"}
    $stem = "BashExecutor-$v-x64"
    $path = Join-Path $root "$stem-setup.exe"
    $line = (Get-FileHash -LiteralPath $path).Hash + "  $stem-setup.exe"
    if ((Get-Content -LiteralPath "$root\$stem-SHA256.txt") -notcontains $line) {throw "Checksum failure: $v"}
    return $path
}
function Invoke-Package([string]$file,[string]$options,[bool]$locked=$false) {
    $process = Start-Process -FilePath $file -ArgumentList $options -WindowStyle Hidden -Wait -PassThru
    Write-Host "$(Split-Path $file -Leaf) exit=$($process.ExitCode)"
    if (($locked -and $process.ExitCode -ne 32) -or (!$locked -and $process.ExitCode -ne 0)) {throw "Unexpected exit code: $($process.ExitCode)"}
}
function Assert-Version([string]$v) {
    $record = Get-ItemProperty -LiteralPath $uninstallKey
    if ($record.InstallLocation.Trim('"') -ne $target -or $record.UninstallString.Trim('"') -ne $uninstaller) { throw "Unexpected install location" }
    if ($record.DisplayVersion -ne $v -or (Get-Item -LiteralPath $exe).VersionInfo.ProductVersion -ne $v) {throw "Version mismatch: $v"}
    if (!(Test-Path -LiteralPath $uninstaller -PathType Leaf)) {throw 'Missing uninstaller'}
    if ($v -eq $version) {
        $reference = Join-Path $PSScriptRoot 'src-tauri\target\release\bash-executor.exe'
        if ($record.Publisher -ne 'MnZnMX') {throw 'Publisher mismatch'}
        # Tauri temporarily patches its 3-byte bundle-kind tag when embedding the NSIS payload.
        python -B -c "import pathlib,sys; a,b=[pathlib.Path(p).read_bytes() for p in sys.argv[1:]]; i=next((j for j,(x,y) in enumerate(zip(a,b)) if x!=y),-1); sys.exit(0 if a==b or (i>=0 and a[i:i+3]==b'NSS' and b[i:i+3]==b'UNK' and a[i+3:]==b[i+3:]) else 1)" $exe $reference
        if ($LASTEXITCODE) {throw 'Installed binary mismatch'}
    }
    Write-Host "Verified $v, publisher=$($record.Publisher)"
}
function Assert-Fixtures {
    foreach ($name in $fixtures.Keys) {
        if ((Get-FileHash -LiteralPath (Join-Path $target $name)).Hash -ne $fixtures[$name]) {throw "Data changed: $name"}
    }
}
function Assert-Removed {
    if ((Test-Path -LiteralPath $exe) -or (Test-Path -LiteralPath $uninstaller) -or (Test-Path -LiteralPath $uninstallKey)) {throw 'Uninstall incomplete'}
    Assert-Fixtures
    Assert-NoInstall
}
$old = Get-VerifiedSetup $Previous
$new = Get-VerifiedSetup $version
Assert-NoInstall
if (Test-Path -LiteralPath $target) {throw 'Test folder already exists'}
Write-Host "New test location: $target"
Invoke-Package $old "/S /NS /D=$target"
Assert-Version $Previous
$fixtures = @{}
foreach ($name in @('commands\groups.json','commands\backups\1700000000000000000.json','logs\desktop\100-1-1.out','keep.txt')) {
    $path = Join-Path $target $name
    New-Item -ItemType Directory -Force -Path (Split-Path $path -Parent) | Out-Null
    if ($name.EndsWith('.json')) {
        Copy-Item -LiteralPath "$root\commands\groups.example.json" -Destination $path
    } else {
        Set-Content -LiteralPath $path -Value '本地保留数据' -Encoding UTF8
    }
    $fixtures[$name] = (Get-FileHash -LiteralPath $path).Hash
}
$lock = [IO.File]::Open($exe, 'Open', 'Read', 'Read')
try { Invoke-Package $new "/S /NS /UPDATE" $true } finally { $lock.Dispose() }
Assert-Version $Previous
Assert-Fixtures
Invoke-Package $new "/S /NS /UPDATE"
Assert-Version $version
Assert-Fixtures
Invoke-Package $new "/S /NS"
Assert-Version $version
Assert-Fixtures
$lock = [IO.File]::Open($exe, 'Open', 'Read', 'Read')
# NSIS normally delegates to a temporary copy. _?= keeps the busy check
# in the caller, so its status is observable and the locked app remains intact.
try { Invoke-Package $uninstaller "/S _?=$target" $true } finally { $lock.Dispose() }
Assert-Version $version
Invoke-Package $uninstaller "/S"
Assert-Removed
Invoke-Package $new "/S /NS /D=$target"
Assert-Version $version
Assert-Fixtures
Invoke-Package $uninstaller "/S"
Assert-Removed
# No payloads or user files left behind by a clean install and uninstall.
$target = Join-Path $PSScriptRoot ("src-tauri\target\Clean " + [Guid]::NewGuid().ToString('N'))
if (Test-Path -LiteralPath $target) {throw 'Test folder already exists'}
$exe = Join-Path $target 'bash-executor.exe'
$uninstaller = Join-Path $target 'uninstall.exe'
$fixtures = @{}
Invoke-Package $new "/S /NS /D=$target"
Assert-Version $version
Invoke-Package $uninstaller "/S"
Assert-Removed
if (Test-Path -LiteralPath $target) {throw 'Empty install folder left behind'}
Write-Host 'PASS: upgrade, repair, locked files, uninstall, reinstall, data retention, clean cycle'
