<#
.SYNOPSIS
  Measures idle RAM and CPU of a PORTABLE SHADOW HUB exe and its WebView2 processes (Step 5 plan section 6).

.DESCRIPTION
  Starts the exe, waits for its window, lets it settle, then takes -Samples samples of -SampleSeconds each.
  Each sample reports:
    - RAM: sum of the private working set of shadow-hub.exe and every descendant process
      (the msedgewebview2.exe tree), plus the plain working set for reference;
    - CPU: process time used by that tree during the sample, as a percentage of all logical cores.
  Prints one line per sample and a JSON summary with the median. Closes the app gracefully at the end.

  Safety: refuses to run unless portable.txt sits next to the exe, so the normal data root is never used.
  Reads only process counters. No data, paths to user folders or secrets are written anywhere.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts/perf/measure.ps1 -Exe C:\perf\app\shadow-hub.exe -Mode desktop
  powershell -ExecutionPolicy Bypass -File scripts/perf/measure.ps1 -Exe C:\perf\app\shadow-hub.exe -Mode tv
  powershell -ExecutionPolicy Bypass -File scripts/perf/measure.ps1 -Exe C:\perf\app\shadow-hub.exe -Mode desktop -Minimize
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$Exe,
  [ValidateSet('desktop', 'tv')][string]$Mode = 'desktop',
  [int]$WarmupSeconds = 60,
  [int]$Samples = 5,
  [int]$SampleSeconds = 60,
  [switch]$Minimize,
  [string]$Label = ''
)

$ErrorActionPreference = 'Stop'

$exePath = (Resolve-Path -LiteralPath $Exe).Path
$exeDirectory = Split-Path -Parent $exePath
if (-not (Test-Path -LiteralPath (Join-Path $exeDirectory 'portable.txt'))) {
  throw 'Refusing: no portable.txt next to the exe, so this would use the normal data root.'
}

Add-Type -Namespace ShadowHubPerf -Name Native -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool ShowWindow(System.IntPtr hWnd, int nCmdShow);
[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags);
'@

# Keep the PC awake while measuring (ES_CONTINUOUS | ES_SYSTEM_REQUIRED). This is a request held by this
# script's thread only; Windows drops it when the script exits. No power setting is changed.
[void][ShadowHubPerf.Native]::SetThreadExecutionState([uint32]'0x80000001')

function Get-Tree([int]$RootId) {
  $all = Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, Name
  $ids = New-Object System.Collections.Generic.List[int]
  $ids.Add($RootId)
  $index = 0
  while ($index -lt $ids.Count) {
    $parent = $ids[$index]
    foreach ($process in $all) {
      if ($process.ParentProcessId -eq $parent -and -not $ids.Contains([int]$process.ProcessId)) {
        $ids.Add([int]$process.ProcessId)
      }
    }
    $index++
  }
  return $ids
}

function Get-CpuTimes($Ids) {
  $times = @{}
  foreach ($id in $Ids) {
    try { $times[$id] = (Get-Process -Id $id).TotalProcessorTime.TotalMilliseconds } catch { }
  }
  return $times
}

function Get-Memory($Ids) {
  $counters = Get-CimInstance Win32_PerfRawData_PerfProc_Process -Property IDProcess, WorkingSetPrivate, WorkingSet
  $private = [double]0
  $workingSet = [double]0
  foreach ($counter in $counters) {
    if ($Ids -contains [int]$counter.IDProcess) {
      $private += [double]$counter.WorkingSetPrivate
      $workingSet += [double]$counter.WorkingSet
    }
  }
  return @{ PrivateMB = [math]::Round($private / 1MB, 1); WorkingSetMB = [math]::Round($workingSet / 1MB, 1) }
}

function Get-Median([double[]]$Values) {
  $sorted = $Values | Sort-Object
  $count = $sorted.Count
  if ($count % 2 -eq 1) { return $sorted[[int][math]::Floor($count / 2)] }
  return ($sorted[$count / 2 - 1] + $sorted[$count / 2]) / 2
}

$arguments = if ($Mode -eq 'tv') { '--fullscreen' } else { '--desktop' }
$cores = [Environment]::ProcessorCount
$clock = [System.Diagnostics.Stopwatch]::StartNew()
$app = Start-Process -FilePath $exePath -ArgumentList $arguments -WorkingDirectory $exeDirectory -PassThru

$windowShownMs = $null
while ($clock.Elapsed.TotalSeconds -lt 60) {
  $app.Refresh()
  if ($app.HasExited) { throw "The app exited during startup (exit code $($app.ExitCode))." }
  if ($app.MainWindowHandle -ne [IntPtr]::Zero) { $windowShownMs = $clock.ElapsedMilliseconds; break }
  Start-Sleep -Milliseconds 100
}
if ($null -eq $windowShownMs) { throw 'The app window did not appear within 60 s.' }

# Wait until the WebView2 processes exist, so a minimize never races the WebView's startup.
$webViewReadyMs = $null
while ($clock.Elapsed.TotalSeconds -lt 60) {
  if ((Get-Tree $app.Id).Count -gt 1) { $webViewReadyMs = $clock.ElapsedMilliseconds; break }
  Start-Sleep -Milliseconds 200
}
if ($null -eq $webViewReadyMs) { throw 'No WebView2 process appeared within 60 s.' }
Start-Sleep -Seconds 5

if ($Minimize) { [void][ShadowHubPerf.Native]::ShowWindow($app.MainWindowHandle, 6) }

$results = @()
try {
Start-Sleep -Seconds $WarmupSeconds

for ($sample = 1; $sample -le $Samples; $sample++) {
  $ids = Get-Tree $app.Id
  $before = Get-CpuTimes $ids
  $start = $clock.Elapsed.TotalMilliseconds
  Start-Sleep -Seconds $SampleSeconds
  $elapsed = $clock.Elapsed.TotalMilliseconds - $start
  $app.Refresh()
  if ($app.HasExited) { throw "The app exited during sample $sample; this run is invalid." }
  if ($elapsed -gt 1000 * ($SampleSeconds + 15)) {
    throw "Sample $sample took $([math]::Round($elapsed / 1000)) s instead of $SampleSeconds s (sleep or stall); this run is invalid."
  }
  $ids = Get-Tree $app.Id
  $after = Get-CpuTimes $ids
  $used = [double]0
  foreach ($id in $after.Keys) { if ($before.ContainsKey($id)) { $used += $after[$id] - $before[$id] } }
  $cpu = [math]::Round(100 * $used / ($elapsed * $cores), 3)
  $memory = Get-Memory $ids
  $row = [pscustomobject]@{
    Sample = $sample; Processes = $ids.Count; PrivateMB = $memory.PrivateMB
    WorkingSetMB = $memory.WorkingSetMB; CpuPercent = $cpu
  }
  $results += $row
  Write-Host ("sample {0}: {1} processes, private WS {2} MB, WS {3} MB, CPU {4} %" -f `
      $row.Sample, $row.Processes, $row.PrivateMB, $row.WorkingSetMB, $row.CpuPercent)
}
} finally {
  # Always close the measured app, even when a run is aborted. Restore first: a minimized
  # window does not take the close message reliably.
  $app.Refresh()
  if (-not $app.HasExited) {
    [void][ShadowHubPerf.Native]::ShowWindow($app.MainWindowHandle, 9)
    Start-Sleep -Milliseconds 500
    [void]$app.CloseMainWindow()
    if (-not $app.WaitForExit(20000)) {
      Write-Warning 'The app did not close within 20 s; stopping the measured exe only.'
      Stop-Process -Id $app.Id
    }
  }
}

$summary = [pscustomobject]@{
  Label           = $Label
  Mode            = $Mode
  Minimized       = [bool]$Minimize
  LogicalCores    = $cores
  WindowShownMs   = $windowShownMs
  WebViewReadyMs  = $webViewReadyMs
  WarmupSeconds   = $WarmupSeconds
  SampleSeconds   = $SampleSeconds
  Samples         = $Samples
  MedianPrivateMB = Get-Median ($results | ForEach-Object { [double]$_.PrivateMB })
  MaxPrivateMB    = ($results | Measure-Object PrivateMB -Maximum).Maximum
  MedianWorkingSetMB = Get-Median ($results | ForEach-Object { [double]$_.WorkingSetMB })
  MedianCpuPercent = Get-Median ($results | ForEach-Object { [double]$_.CpuPercent })
  MaxCpuPercent   = ($results | Measure-Object CpuPercent -Maximum).Maximum
}
$summary | ConvertTo-Json -Compress
