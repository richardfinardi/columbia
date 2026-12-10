# Instala somente o router de trava M14. Nao trava nem destrava usuarios.
param([string]$PastaApi = "C:\api-dados")
$ErrorActionPreference = "Stop"
$api = Join-Path $PastaApi "api.py"
$mod = Join-Path $PastaApi "trava_m14_columbia.py"
$secret = Join-Path $PastaApi "trava_m14.secret.json"
$tmp = "$mod.download"
$cfg = Join-Path $PastaApi "configurar_trava_m14_temporario.py"
$origem = "https://raw.githubusercontent.com/richardfinardi/columbia/main/travar/trava_m14_columbia.py"
if (!(Test-Path -LiteralPath $api)) { throw "api.py nao encontrado em $PastaApi" }
$python = (Get-Command python.exe -ErrorAction Stop).Source
$stamp = Get-Date -Format "yyyyMMdd_HHmmss"
$backup = "$api.backup_trava_m14_$stamp"
$backupMod = "$mod.backup_$stamp"
$hadMod = Test-Path -LiteralPath $mod
$utf8 = [System.Text.UTF8Encoding]::new($false)

try {
    & curl.exe --fail --silent --show-error --location --max-time 45 --output $tmp $origem
    if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $tmp)) { throw "Falha no download do modulo." }
    $conteudo = [IO.File]::ReadAllText($tmp)
    if (!$conteudo.Contains('def trava_m14(') -or !$conteudo.Contains('def _unlock(')) { throw "Modulo incompleto." }
    $original = [IO.File]::ReadAllText($api)
    $marca = 'app.include_router(_horas_router)'
    $inclusao = 'app.include_router(_trava_m14_router)'
    $novo = $original
    if (!$original.Contains($inclusao)) {
        $pattern = '(?m)^app\.include_router\(_horas_router\)[ \t]*\r?$'
        if ([regex]::Matches($original, $pattern).Count -ne 1) { throw "Ponto de integracao nao encontrado de forma inequivoca. Nada foi alterado." }
        $novo = [regex]::Replace($original, $pattern, {param($m) $m.Value.TrimEnd() + [Environment]::NewLine + 'from trava_m14_columbia import router as _trava_m14_router' + [Environment]::NewLine + 'app.include_router(_trava_m14_router)'})
    }
    Copy-Item -LiteralPath $api -Destination $backup
    if ($hadMod) { Copy-Item -LiteralPath $mod -Destination $backupMod }
    try {
        Move-Item -LiteralPath $tmp -Destination $mod -Force
        if ($novo -ne $original) { [IO.File]::WriteAllText($api, $novo, $utf8) }
        Push-Location $PastaApi
        try {
            & $python -m py_compile "api.py" "trava_m14_columbia.py"
            if ($LASTEXITCODE -ne 0) { throw "Erro de sintaxe Python." }
            & $python -c "import trava_m14_columbia"
            if ($LASTEXITCODE -ne 0) { throw "Erro ao importar o router." }
            if (!(Test-Path -LiteralPath $secret)) {
                $codigo = @'
import hashlib
import json
import secrets
import string
from pathlib import Path

alphabet = string.ascii_letters + string.digits
password = ''.join(secrets.choice(alphabet) for _ in range(20))
salt = secrets.token_bytes(32)
digest = hashlib.pbkdf2_hmac('sha256', password.encode('utf-8'), salt, 600000)
p = Path('trava_m14.secret.json')
with p.open('x', encoding='utf-8') as f:
    json.dump({'salt': salt.hex(), 'hash': digest.hex()}, f)
print('')
print('SENHA M14 (20 caracteres): ' + password)
print('Guarde esta senha em local seguro. Ela nao sera exibida novamente.')
'@
                [IO.File]::WriteAllText($cfg, $codigo, $utf8)
                & $python $cfg
                if ($LASTEXITCODE -ne 0) { throw "Erro ao configurar senha." }
            } else { Write-Host "Senha existente preservada." }
        } finally { Pop-Location }
    } catch {
        Copy-Item -LiteralPath $backup -Destination $api -Force
        if ($hadMod) { Copy-Item -LiteralPath $backupMod -Destination $mod -Force }
        elseif (Test-Path -LiteralPath $mod) { Remove-Item -LiteralPath $mod -Force }
        throw
    }
    Write-Host ""
    Write-Host "TRAVA M14 INSTALADA. Nenhuma permissao foi alterada." -ForegroundColor Green
    Write-Host "Backup: $backup"
    Write-Host "Reinicie a API pelo start.bat existente."
    Write-Host "Acesse https://consultoriarf.net/columbia/travar/"
} finally {
    if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Force }
    if (Test-Path -LiteralPath $cfg) { Remove-Item -LiteralPath $cfg -Force }
}
