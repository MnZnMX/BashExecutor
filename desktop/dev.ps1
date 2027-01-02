param([ValidateSet('dev','build','test','package')][string]$Mode = 'dev')
$ErrorActionPreference = 'Stop'
Push-Location $PSScriptRoot
try {
    $tools = Join-Path (Split-Path $PSScriptRoot -Parent) '.tools'
    if (Test-Path "$tools/cargo/bin/cargo.exe") {
        $env:CARGO_HOME = "$tools/cargo"
        $env:RUSTUP_HOME = "$tools/rustup"
        $env:Path = "$tools/cargo/bin;$env:Path"
    }
    $env:CARGO_PROFILE_DEV_DEBUG = '0'
    if ($Mode -eq 'test') {
        pnpm test
        if ($LASTEXITCODE) { throw "Vue tests failed" }
        wsl.exe --exec timeout 20 python3 -B src-tauri/backend/test_bridge.py
        if ($LASTEXITCODE) { throw 'PTY test failed' }
        cargo test --manifest-path src-tauri/Cargo.toml --locked -- --include-ignored
    } else {
        if (!(Test-Path node_modules)) {
            pnpm install --frozen-lockfile --ignore-scripts --store-dir "$tools/pnpm"
            if ($LASTEXITCODE) { throw 'pnpm install failed' }
        }
        if ($Mode -eq 'package') {
            pnpm exec tauri build --bundles nsis
            if ($LASTEXITCODE) { throw 'Windows bundle failed' }
            python -B package_preview.py
        } elseif ($Mode -eq 'build') {
            pnpm exec tauri build --debug --no-bundle
        } else {
            pnpm exec tauri dev
        }
    }
    if ($LASTEXITCODE) { throw "$Mode failed" }
} finally { Pop-Location }
