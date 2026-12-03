$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Net.Http
Set-Location $PSScriptRoot
if (-not (Test-Path ".venv\Scripts\python.exe")) {
    throw "Run python -m venv .venv and install requirements first. See README.md."
}
if (-not (Test-Path "node_modules")) {
    throw "Run npm install first. See README.md."
}
$nodeProcess = Start-Process -FilePath (Get-Command node).Source -ArgumentList "backend\server.js" -PassThru -NoNewWindow
try {
    $apiPort = if ($env:PORT) { $env:PORT } else { "3001" }
    if (-not $env:TRIAGE_API_URL) { $env:TRIAGE_API_URL = "http://127.0.0.1:$apiPort" }
    $ready = $false
    for ($i = 0; $i -lt 30; $i++) {
        if ($nodeProcess.HasExited) { throw "API failed to start. Check configuration and port availability." }
        try {
            $health = Invoke-RestMethod "$env:TRIAGE_API_URL/api/health" -TimeoutSec 1
            if ($health.status -eq "ok") { $ready = $true; break }
        } catch [System.Net.WebException] {
            Start-Sleep -Milliseconds 500
        } catch [System.Net.Http.HttpRequestException] {
            Start-Sleep -Milliseconds 500
        }
    }
    if (-not $ready) { throw "API did not become ready." }
    & ".venv\Scripts\python.exe" -m streamlit run frontend\app.py --server.address 127.0.0.1
} finally {
    if (-not $nodeProcess.HasExited) { Stop-Process -Id $nodeProcess.Id }
}
