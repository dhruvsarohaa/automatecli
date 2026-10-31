$taskStalledTest = Get-CimInstance Win32_Process -Filter "ProcessId = 12336"
if ($taskStalledTest -and $taskStalledTest.ParentProcessId -eq 21088 -and $taskStalledTest.CommandLine -match 'project-foundation\.test\.ts') {
    Stop-Process -Id $taskStalledTest.ProcessId -Force
    Write-Output 'Stopped only the stalled project-foundation test worker from this consolidation test run'
} else {
    Write-Output 'The expected test worker is no longer running; no process was stopped'
}
