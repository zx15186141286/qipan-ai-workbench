param([switch]$OpenBrowser)
$ErrorActionPreference = 'Stop'
$workflowRoot = $PSScriptRoot
$runtimeFile = Join-Path $workflowRoot '.runtime.json'
$studioScript = Join-Path $workflowRoot 'studio\server.mjs'
$runningUrl = $null

if (Test-Path -LiteralPath $runtimeFile) {
    try {
        $runtime = Get-Content -Raw -LiteralPath $runtimeFile | ConvertFrom-Json
        $runtimeUri = [uri]$runtime.url
        if ($runtimeUri.Scheme -eq 'http' -and $runtimeUri.Host -eq '127.0.0.1') {
            $probe = Invoke-RestMethod -Uri ($runtime.url + '/api/bootstrap') -TimeoutSec 2
            if ($probe.token -and $null -ne $probe.config) { $runningUrl = $runtime.url }
        }
    } catch { }
}

if (-not $runningUrl) {
    $nodeExecutable = (Get-Command node -ErrorAction Stop).Source
    $nodeProcess = Start-Process -FilePath $nodeExecutable -ArgumentList ('"' + $studioScript + '"') -WorkingDirectory $workflowRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $workflowRoot 'studio.log') -RedirectStandardError (Join-Path $workflowRoot 'studio-error.log')
    for ($attempt = 0; $attempt -lt 40; $attempt++) {
        Start-Sleep -Milliseconds 250
        if ($nodeProcess.HasExited) { throw 'Workflow server stopped. Check workflow/studio-error.log.' }
        if (Test-Path -LiteralPath $runtimeFile) {
            try {
                $runtime = Get-Content -Raw -LiteralPath $runtimeFile | ConvertFrom-Json
                if ($runtime.pid -eq $nodeProcess.Id) { $runningUrl = $runtime.url; break }
            } catch { }
        }
    }
    if (-not $runningUrl) { throw 'Workflow server did not become ready. Check workflow/studio-error.log.' }
}

Write-Host "Workflow: $runningUrl"
if ($OpenBrowser) { Start-Process -FilePath $runningUrl -WindowStyle Hidden }
