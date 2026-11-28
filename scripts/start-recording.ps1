param([switch]$NoRecording)
$root = Split-Path -Parent $PSScriptRoot
$port = if ($env:PCOL_PORT) { $env:PCOL_PORT } else { '18763' }
$status = $null
try {
  $status = Invoke-RestMethod ('http://127.0.0.1:' + $port + '/status') -TimeoutSec 2
} catch {}
if ($status) {
  if ($status.service -eq 'pcol-recording') { Write-Output ('PCOL recording server is already running (v' + $status.version + ', recording=' + $status.recording + '). Restart it to apply code or recording changes.'); return }
  throw 'The PCOL recording port is already in use by another service.'
}
$node = (Get-Command node -ErrorAction Stop).Source
$server = Join-Path $PSScriptRoot 'recording-server.js'
$env:PCOL_RECORDING = $(if ($NoRecording) { '0' } else { '1' })
$process = Start-Process -FilePath $node -ArgumentList ('"' + $server + '"') -WorkingDirectory $root -WindowStyle Hidden -PassThru
Write-Output ('PCOL recording server started (process ' + $process.Id + ').')
