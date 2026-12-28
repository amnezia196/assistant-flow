# Assistant Flow: install to an existing Obsidian vault discovered from Obsidian settings.
# Does not require typing a vault path. Does not edit notes or plugin settings.
$ErrorActionPreference = 'Stop'
try {
    $scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
    $source = Join-Path $scriptDir 'assistant-flow'
    $registryFile = Join-Path $env:APPDATA 'obsidian\obsidian.json'
    if (-not (Test-Path -LiteralPath $registryFile)) {
        throw "Не найден список хранилищ Obsidian: $registryFile"
    }
    $cfg = Get-Content -LiteralPath $registryFile -Raw -Encoding UTF8 | ConvertFrom-Json
    if (-not $cfg.vaults) { throw 'В конфигурации Obsidian нет хранилищ.' }

    $vaults = @(
        foreach ($v in $cfg.vaults.PSObject.Properties) {
            $path = [string]$v.Value.path
            if ($path -and (Test-Path -LiteralPath $path -PathType Container)) {
                [pscustomobject]@{ Path = $path; Open = [bool]$v.Value.open; Timestamp = [double]$v.Value.ts }
            }
        }
    )
    if ($vaults.Count -eq 0) { throw 'Ни одно зарегистрированное хранилище не доступно. Используйте ручную установку.' }

    if ($vaults.Count -eq 1) {
        $chosen = $vaults[0]
    } elseif (@($vaults | Where-Object { $_.Open }).Count -eq 1) {
        $chosen = @($vaults | Where-Object { $_.Open })[0]
    } else {
        Write-Host 'Найдено несколько хранилищ. Укажите номер (без ввода пути):'
        for ($i=0; $i -lt $vaults.Count; $i++) { Write-Host "[$($i+1)] $($vaults[$i].Path)" }
        $raw = Read-Host 'Номер хранилища'
        $index = 0
        if (-not [int]::TryParse($raw, [ref]$index) -or $index -lt 1 -or $index -gt $vaults.Count) {
            throw 'Неверный номер хранилища.'
        }
        $chosen = $vaults[$index - 1]
    }

    $target = Join-Path $chosen.Path '.obsidian\plugins\assistant-flow'
    New-Item -ItemType Directory -Force -Path $target | Out-Null
    foreach ($file in @('main.js', 'manifest.json', 'styles.css')) {
        Copy-Item -LiteralPath (Join-Path $source $file) -Destination (Join-Path $target $file) -Force
    }
    Write-Host "`nAssistant Flow установлен в: $target" -ForegroundColor Green
    Write-Host 'Теперь перезапустите Obsidian и включите Assistant Flow в Настройки -> Сторонние плагины.'
} catch {
    Write-Host "Ошибка установки: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
}
