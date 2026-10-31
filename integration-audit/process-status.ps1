$taskNodeProcesses = Get-CimInstance Win32_Process -Filter "Name = 'node.exe'"
$taskNodeProcesses | ForEach-Object {
    $taskProcess = Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue
    $taskLabel = [regex]::Match($_.CommandLine, '[a-zA-Z0-9_-]+\.test\.ts').Value
    if (-not $taskLabel) {
        if ($_.CommandLine -match '--test') { $taskLabel = 'test runner' }
        elseif ($_.CommandLine -match 'serve-compare') { $taskLabel = 'comparison preview' }
        elseif ($_.CommandLine -match 'next') { $taskLabel = 'Next server or worker' }
        else { $taskLabel = 'other Node process' }
    }
    [pscustomobject]@{ PID = $_.ProcessId; Parent = $_.ParentProcessId; Label = $taskLabel; Started = $_.CreationDate; CPU = $taskProcess.CPU }
} | Format-Table -AutoSize
Get-NetTCPConnection -State Listen -LocalPort 3105,3106,3107 -ErrorAction SilentlyContinue | Select-Object LocalPort,OwningProcess | Format-Table -AutoSize
