$ErrorActionPreference = 'Stop'
$scriptFile = Join-Path $PSScriptRoot 'live.mjs'
$url = node $scriptFile --url
if ($LASTEXITCODE -ne 0) { throw 'Identificador de conversa inválido.' }
function Test-Panel {
    try {
        $page = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 2
        return $page.Content.Contains('id="dashboard-live"')
    } catch { return $false }
}
if (!(Test-Panel)) {
    Start-Process -FilePath (Get-Command node.exe).Source -ArgumentList ('"' + $scriptFile + '"') -WindowStyle Hidden
    foreach ($attempt in 1..8) {
        Start-Sleep -Milliseconds 250
        if (Test-Panel) { break }
    }
}
if (!(Test-Panel)) { throw 'O servidor local do painel não respondeu.' }
Write-Output $url
