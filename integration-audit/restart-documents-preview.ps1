$ErrorActionPreference = 'Stop'
$taskRoot = Split-Path -Parent $PSScriptRoot
$taskServersFile = Join-Path $taskRoot 'unslop-review\comparison\servers.json'
$taskServers = Get-Content -LiteralPath $taskServersFile -Raw | ConvertFrom-Json
$taskServer = $taskServers | Where-Object { $_.url -eq 'http://127.0.0.1:3106' }
if (-not $taskServer) { throw 'The owned Documents preview was not recorded.' }
$taskState = Invoke-RestMethod -Uri 'http://127.0.0.1:3106/api/state/lightweight' -TimeoutSec 10
if (@($taskState.runs | Where-Object { $_.status -eq 'running' }).Count) { throw 'A preview task is still running; leave it available until it finishes.' }
$taskProcess = Get-CimInstance Win32_Process -Filter "ProcessId = $($taskServer.pid)"
if (-not $taskProcess -or $taskProcess.Name -ne 'node.exe' -or $taskProcess.CommandLine -notmatch 'serve-compare\.cjs' -or $taskProcess.CommandLine -notmatch 'project-what-overlaps-with-your-idea-2' -or $taskProcess.CommandLine -notmatch '\b3106\b') { throw 'The recorded PID does not belong to the owned Documents comparison preview.' }
$taskOriginal = @(Get-NetTCPConnection -State Listen -LocalPort 3105 -ErrorAction SilentlyContinue)
if ($taskOriginal.OwningProcess -contains $taskProcess.ProcessId) { throw 'Refusing to stop the port 3105 process.' }
$taskChildren = @(Get-CimInstance Win32_Process -Filter "ParentProcessId = $($taskProcess.ProcessId)" | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -match 'next' })
Stop-Process -Id $taskProcess.ProcessId
foreach ($taskChild in $taskChildren) {
  $taskCurrent = Get-CimInstance Win32_Process -Filter "ProcessId = $($taskChild.ProcessId)"
  if ($taskCurrent -and $taskCurrent.ParentProcessId -eq $taskProcess.ProcessId -and $taskCurrent.CommandLine -eq $taskChild.CommandLine) { Stop-Process -Id $taskChild.ProcessId -ErrorAction SilentlyContinue }
}
Write-Output "Stopped only owned Documents preview PID $($taskProcess.ProcessId) and its Next workers."
