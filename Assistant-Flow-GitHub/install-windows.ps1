[CmdletBinding()]
param(
    [switch]$CheckOnly,
    [string]$VaultPath,
    [string]$RegistryPath,
    [string]$SourceRoot
)
# Optional PowerShell installer; works in Windows PowerShell 5.1 and later.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2
$assetNames = @('main.js', 'manifest.json', 'styles.css')
$pluginId = 'assistant-flow'

function Test-AbsoluteVaultPath([string]$Path) {
    return ($Path -match '^(?:[A-Za-z]:[\\/]|\\\\[^\\]+\\[^\\]+(?:\\|$))')
}

function Test-RedirectedItem([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return $false }
    $item = Get-Item -LiteralPath $Path -Force
    return (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0)
}

function Write-AtomicAsset([string]$Path, [byte[]]$Bytes) {
    $tempPath = Join-Path (Split-Path -Parent $Path) ('.assistant-flow-' + [guid]::NewGuid().ToString('N'))
    try {
        [System.IO.File]::WriteAllBytes($tempPath, $Bytes)
        if ([System.IO.File]::Exists($Path)) {
            [System.IO.File]::Replace($tempPath, $Path, $null)
        } else {
            [System.IO.File]::Move($tempPath, $Path)
        }
    } finally {
        if ([System.IO.File]::Exists($tempPath)) { [System.IO.File]::Delete($tempPath) }
    }
}

try {
    if (-not $SourceRoot) { $SourceRoot = Split-Path -Parent $MyInvocation.MyCommand.Path }
    $sourceCandidates = @((Join-Path $SourceRoot $pluginId), (Join-Path $SourceRoot 'dist\assistant-flow'))
    $source = $null
    foreach ($candidate in $sourceCandidates) {
        if (Test-Path -LiteralPath $candidate -PathType Container) { $source = $candidate; break }
    }
    if (-not $source) { throw 'Не найдены готовые файлы плагина. Полностью распакуйте архив.' }
    $payload = @{}
    foreach ($name in $assetNames) {
        $assetPath = Join-Path $source $name
        if (-not (Test-Path -LiteralPath $assetPath -PathType Leaf) -or (Test-RedirectedItem $assetPath)) {
            throw "В архиве отсутствует обычный файл: $name"
        }
        $payload[$name] = [System.IO.File]::ReadAllBytes($assetPath)
        if ($payload[$name].Length -eq 0) { throw "В архиве пустой файл: $name" }
    }
    try { $manifest = (Get-Content -LiteralPath (Join-Path $source 'manifest.json') -Raw -Encoding UTF8) | ConvertFrom-Json }
    catch { throw 'Повреждён manifest.json; скачайте архив заново.' }
    if (-not $manifest -or -not $manifest.PSObject.Properties['id'] -or $manifest.id -ne $pluginId) {
        throw 'Этот архив содержит другой плагин.'
    }
    if (-not $manifest.PSObject.Properties['version'] -or [string]$manifest.version -notmatch '^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$') {
        throw 'В manifest.json отсутствует корректная версия.'
    }

    $explicitVault = -not [string]::IsNullOrWhiteSpace($VaultPath)
    if (-not $explicitVault) {
        if (-not $RegistryPath) {
            $roaming = $env:APPDATA
            if ([string]::IsNullOrWhiteSpace($roaming)) { $roaming = Join-Path $env:USERPROFILE 'AppData\Roaming' }
            $RegistryPath = Join-Path $roaming 'obsidian\obsidian.json'
        }
        if (-not (Test-Path -LiteralPath $RegistryPath -PathType Leaf)) {
            throw 'Откройте хранилище в Obsidian хотя бы один раз, затем закройте приложение и повторите установку.'
        }
        try { $cfg = (Get-Content -LiteralPath $RegistryPath -Raw -Encoding UTF8) | ConvertFrom-Json }
        catch { throw 'Не удалось прочитать список хранилищ Obsidian.' }
        if (-not $cfg -or -not $cfg.PSObject.Properties['vaults'] -or -not ($cfg.vaults -is [pscustomobject])) {
            throw 'Некорректный список хранилищ Obsidian.'
        }
        $seen = @{}
        $vaults = @(
            foreach ($entry in $cfg.vaults.PSObject.Properties) {
                $item = $entry.Value
                if (-not $item -or -not $item.PSObject.Properties['path']) { continue }
                $candidatePath = [string]$item.path
                if ([string]::IsNullOrWhiteSpace($candidatePath) -or -not (Test-AbsoluteVaultPath $candidatePath)) { continue }
                if (-not (Test-Path -LiteralPath $candidatePath -PathType Container)) { continue }
                $fullPath = [System.IO.Path]::GetFullPath($candidatePath).TrimEnd('\', '/')
                $pathRoot = [System.IO.Path]::GetPathRoot($fullPath).TrimEnd('\', '/')
                if ($fullPath -eq $pathRoot -or $seen.ContainsKey($fullPath)) { continue }
                $seen[$fullPath] = $true
                $isOpen = $false
                if ($item.PSObject.Properties['open']) { $isOpen = $item.open -eq $true }
                $stamp = 0.0
                if ($item.PSObject.Properties['ts']) { [void][double]::TryParse([string]$item.ts, [ref]$stamp) }
                [pscustomobject]@{ Path = $fullPath; Open = $isOpen; Timestamp = $stamp }
            }
        )
        $vaults = @($vaults | Sort-Object -Property @{Expression='Open'; Descending=$true}, @{Expression='Timestamp'; Descending=$true}, Path)
        if ($vaults.Count -eq 0) { throw 'Не найдено доступное хранилище. Сначала откройте нужное хранилище в Obsidian.' }
        if ($vaults.Count -eq 1) {
            $VaultPath = $vaults[0].Path
        } else {
            Write-Host 'Найдено несколько хранилищ. Выберите номер:'
            for ($i = 0; $i -lt $vaults.Count; $i++) { Write-Host "$($i + 1). $($vaults[$i].Path)" }
            $answer = Read-Host 'Номер хранилища (пусто — отмена)'
            $selectedIndex = 0
            if (-not [int]::TryParse($answer, [ref]$selectedIndex) -or $selectedIndex -lt 1 -or $selectedIndex -gt $vaults.Count) {
                throw 'Установка отменена: неверный номер хранилища. Ничего не установлено.'
            }
            $VaultPath = $vaults[$selectedIndex - 1].Path
        }
    }
    if ([string]::IsNullOrWhiteSpace($VaultPath) -or -not (Test-AbsoluteVaultPath $VaultPath) -or -not (Test-Path -LiteralPath $VaultPath -PathType Container)) {
        throw 'Хранилище должно быть существующей папкой с абсолютным путём.'
    }
    $VaultPath = [System.IO.Path]::GetFullPath($VaultPath).TrimEnd('\', '/')
    if ($VaultPath -eq [System.IO.Path]::GetPathRoot($VaultPath).TrimEnd('\', '/')) { throw 'Нельзя установить плагин в корень диска.' }
    $config = Join-Path $VaultPath '.obsidian'
    if (-not (Test-Path -LiteralPath $config -PathType Container)) {
        throw 'В хранилище нет стандартной папки .obsidian. Откройте его в Obsidian; при своей папке настроек используйте ручную установку.'
    }
    $plugins = Join-Path $config 'plugins'
    $target = Join-Path $plugins $pluginId
    foreach ($folder in @($config, $plugins, $target, (Join-Path $target '.backups'))) {
        if ((Test-RedirectedItem $folder) -or ((Test-Path -LiteralPath $folder) -and -not (Test-Path -LiteralPath $folder -PathType Container))) {
            throw "Папка назначения содержит ссылку или имеет неверный тип: $folder"
        }
    }
    $previous = @{}
    foreach ($name in $assetNames) {
        $oldFile = Join-Path $target $name
        if ((Test-RedirectedItem $oldFile) -or ((Test-Path -LiteralPath $oldFile) -and -not (Test-Path -LiteralPath $oldFile -PathType Leaf))) {
            throw "Нельзя безопасно заменить файл: $oldFile"
        }
        if ([System.IO.File]::Exists($oldFile)) { $previous[$name] = [System.IO.File]::ReadAllBytes($oldFile) }
        else { $previous[$name] = $null }
    }
    Write-Host "Assistant Flow $($manifest.version)`nХранилище: $VaultPath"
    if ($CheckOnly) {
        Write-Host 'Проверка пройдена. Файлы не изменены.'
        exit 0
    }
    if (-not $explicitVault) {
        $confirmation = Read-Host 'Закройте Obsidian. Нажмите Enter для установки или введите q для отмены'
        if (-not [string]::IsNullOrEmpty($confirmation)) { Write-Host 'Установка отменена.'; exit 1 }
    }
    [void][System.IO.Directory]::CreateDirectory($target)
    $backup = $null
    if (@($assetNames | Where-Object { $null -ne $previous[$_] }).Count -gt 0) {
        $backupName = [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssZ') + '-' + [guid]::NewGuid().ToString('N').Substring(0, 8)
        $backup = Join-Path (Join-Path $target '.backups') $backupName
        [void][System.IO.Directory]::CreateDirectory($backup)
        foreach ($name in $assetNames) {
            if ($null -ne $previous[$name]) { Write-AtomicAsset (Join-Path $backup $name) $previous[$name] }
        }
    }
    $written = New-Object System.Collections.Generic.List[string]
    try {
        foreach ($name in $assetNames) {
            Write-AtomicAsset (Join-Path $target $name) $payload[$name]
            $written.Add($name)
        }
    } catch {
        $rollbackErrors = @()
        for ($i = $written.Count - 1; $i -ge 0; $i--) {
            $name = $written[$i]
            try {
                if ($null -eq $previous[$name]) { [System.IO.File]::Delete((Join-Path $target $name)) }
                else { Write-AtomicAsset (Join-Path $target $name) $previous[$name] }
            } catch { $rollbackErrors += $name }
        }
        if ($rollbackErrors.Count -gt 0) { throw "Запись прервана. Резервная копия: $backup. Не удалось восстановить: $($rollbackErrors -join ', ')" }
        throw 'Не удалось записать файлы. Предыдущая версия сохранена; закройте Obsidian и повторите установку.'
    }
    Write-Host "`nУстановлено: $target" -ForegroundColor Green
    if ($backup) { Write-Host "Предыдущие файлы сохранены: $backup" }
    Write-Host 'Откройте Obsidian -> Настройки -> Сторонние плагины и включите Assistant Flow.'
} catch {
    Write-Host "Ошибка установки: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
}
