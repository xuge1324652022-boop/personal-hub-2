# 定位发布产物并调用升级器执行备份、替换和启动校验。

param(
    [string]$ReleasePath = (Join-Path $PSScriptRoot '../apps/desktop/src-tauri/target/release/app.exe')
)

$ErrorActionPreference = 'Stop'
$candidate = (Get-Item -LiteralPath $ReleasePath).FullName
$installedApp = Join-Path $env:LOCALAPPDATA 'Personal Hub/app.exe'
$hash = (Get-FileHash -LiteralPath $candidate -Algorithm SHA256).Hash
$processes = Get-Process -Name 'app' -ErrorAction SilentlyContinue |
    Where-Object {
        try { $_.Path -eq $installedApp } catch { $false }
    }

foreach ($application in $processes) {
    if ($application.MainWindowHandle -ne [IntPtr]::Zero) {
        [void]$application.CloseMainWindow()
        if (-not $application.WaitForExit(6500)) {
            Write-Warning "Personal Hub (PID $($application.Id)) 未在 6.5 秒内优雅退出，将交由 safe-updater.mjs 按精确可执行路径继续处理。"
        }
    } else {
        Write-Warning "Personal Hub (PID $($application.Id)) 当前无主窗口，将交由 safe-updater.mjs 按精确可执行路径继续处理。"
    }
}

& node (Join-Path $PSScriptRoot 'safe-updater.mjs') $candidate $hash
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
