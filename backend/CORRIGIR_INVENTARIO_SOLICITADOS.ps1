param(
    [string]$Arquivo = 'C:\api-dados\inventario_columbia.py'
)
$ErrorActionPreference = 'Stop'
if (-not (Test-Path -LiteralPath $Arquivo -PathType Leaf)) {
    throw "Arquivo nao encontrado: $Arquivo"
}
$original = [System.IO.File]::ReadAllText($Arquivo, [System.Text.Encoding]::UTF8)
$novoTexto = $original
$novaLinha = if ($original.Contains("`r`n")) { "`r`n" } else { "`n" }

$regras = @(
    @{
        nome = 'Trava de quantidade: solicitado reservado nao e reserva fisica'
        antigo = 'protecao = max(reservado, solicitado_res, detalhado)'
        novo = 'protecao = max(reservado, detalhado)'
    },
    @{
        nome = 'Trava de alteracao de lotes: solicitado nao bloqueia'
        antigo = 'if houve_alteracao_lotes and (reservado > TOL or solicitado_res > TOL or detalhado > TOL):'
        novo = 'if houve_alteracao_lotes and (reservado > TOL or detalhado > TOL):'
    },
    @{
        nome = 'Versao: alteracao de solicitado nao invalida contagem fisica'
        antigo = 'data = {"produto": produto, "lotes": lotes, "reservas": reservas, "nf": nf}'
        novo = ('produto_snapshot = {k: v for k, v in produto.items() if k not in (' +
                '"qtde_solicitada", "qtde_solicitada_reservada")}' + $novaLinha +
                '    data = {"produto": produto_snapshot, "lotes": lotes, "reservas": reservas, "nf": nf}')
    }
)

foreach ($regra in $regras) {
    $ocorrencias = [regex]::Matches($novoTexto, [regex]::Escape($regra.antigo)).Count
    if ($ocorrencias -eq 1) {
        $novoTexto = $novoTexto.Replace($regra.antigo, $regra.novo)
        Write-Host "CORRIGIDO: $($regra.nome)"
    } elseif ($ocorrencias -eq 0 -and $novoTexto.Contains($regra.novo)) {
        Write-Host "JA CORRIGIDO: $($regra.nome)"
    } else {
        throw "VERSAO DIFERENTE. Nao foi alterado nenhum arquivo. Regra: $($regra.nome). Ocorrencias: $ocorrencias"
    }
}

if ($novoTexto -ceq $original) {
    Write-Host 'Arquivo ja estava corrigido. Nenhuma alteracao.'
    exit 0
}

$temporario = "$Arquivo.corrigindo.$PID.py"
$backup = "$Arquivo.bak_$(Get-Date -Format 'yyyyMMdd_HHmmss')"
try {
    $semBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($temporario, $novoTexto, $semBom)

    $launcher = Get-Command py -ErrorAction SilentlyContinue
    if ($launcher) {
        & py -3 -m py_compile $temporario
    } else {
        $python = Get-Command python -ErrorAction SilentlyContinue
        if (-not $python) {
            throw 'Python nao encontrado no PATH para validar a sintaxe. Nenhum arquivo alterado.'
        }
        & python -m py_compile $temporario
    }
    if ($LASTEXITCODE -ne 0) {
        throw 'Sintaxe Python invalida. Nenhum arquivo alterado.'
    }

    Copy-Item -LiteralPath $Arquivo -Destination $backup -ErrorAction Stop
    [System.IO.File]::WriteAllText($Arquivo, $novoTexto, $semBom)
    Write-Host "CORRECAO INSTALADA no arquivo: $Arquivo"
    Write-Host "BACKUP: $backup"
    Write-Host 'REINICIE A API COLUMBIA para ativar. Depois, sincronize novamente os produtos e simule os lotes.'
    Write-Host 'As travas de QTDE_RESERVADA, reserva detalhada, NF, consistencia e Kardex foram preservadas.'
} finally {
    if (Test-Path -LiteralPath $temporario) {
        Remove-Item -LiteralPath $temporario -Force -ErrorAction SilentlyContinue
    }
}
