param([string]$PastaApi = "C:\api-dados")
$ErrorActionPreference = "Stop"
$api = Join-Path $PastaApi "api.py"
$mod = Join-Path $PastaApi "permissoes_columbia.py"
$download = "$mod.sales_download"
$stamp = Get-Date -Format "yyyyMMdd_HHmmss_fff"
$backup = "$api.backup_sales_$stamp"
$modBackup = "$mod.backup_sales_$stamp"
if (!(Test-Path -LiteralPath $api)) { throw "api.py nao encontrado em $PastaApi" }
if (!(Test-Path -LiteralPath $mod)) { throw "Gerenciador de acessos nao encontrado. Instale o gerenciador primeiro." }
$python = (Get-Command python.exe -ErrorAction Stop).Source
$marker = "app.include_router(_permissoes_columbia_router)"
$registration = 'app.middleware("http")(_proteger_sales)'
$code = [IO.File]::ReadAllText($api)
if (!$code.Contains($marker)) { throw "Ponto de integracao nao localizado. Nenhuma alteracao realizada." }
try {
    & curl.exe -fLsS --max-time 60 "https://raw.githubusercontent.com/richardfinardi/columbia/main/backend/permissoes_columbia.py" -o $download
    if ($LASTEXITCODE -ne 0) { throw "Falha no download" }
    $module = [IO.File]::ReadAllText($download)
    if (!$module.Contains('"u_sales"') -or !$module.Contains('async def proteger_sales(')) { throw "Modulo incorreto" }
    Copy-Item -LiteralPath $api -Destination $backup
    Copy-Item -LiteralPath $mod -Destination $modBackup
    try {
        Copy-Item -LiteralPath $download -Destination $mod -Force
        if (!$code.Contains($registration)) {
            $newCode = $code.Replace($marker, ($marker + [Environment]::NewLine + "from permissoes_columbia import proteger_sales as _proteger_sales" + [Environment]::NewLine + $registration))
            [IO.File]::WriteAllText($api, $newCode, [Text.UTF8Encoding]::new($false))
        }
        Push-Location $PastaApi
        try {
            & $python -m py_compile api.py permissoes_columbia.py
            if ($LASTEXITCODE -ne 0) { throw "Erro de sintaxe" }
            & $python -c "from permissoes_columbia import router, proteger_sales, CAMPOS; assert 'u_sales' in CAMPOS; print('U_SALES OK')"
            if ($LASTEXITCODE -ne 0) { throw "Falha na importacao" }
        } finally { Pop-Location }
    } catch {
        Copy-Item -LiteralPath $backup -Destination $api -Force
        Copy-Item -LiteralPath $modBackup -Destination $mod -Force
        throw
    }
    Write-Host "U_SALES instalado com sucesso. Reinicie a API pelo BAT habitual." -ForegroundColor Green
    Write-Host "Backup: $backup"
    Write-Host "Backup: $modBackup"
} finally {
    if (Test-Path -LiteralPath $download) { Remove-Item -LiteralPath $download -Force }
}
