param(
  [int]$Port = 9222,
  [string]$UserDataDir = "",
  [string]$ChromePath = ""
)

$ErrorActionPreference = "Stop"
if (-not $UserDataDir) { $UserDataDir = Join-Path (Get-Location) ".browser-profiles\cdp-chrome" }
if (-not $ChromePath) {
  $candidates = @(
    "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
    "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
    "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe",
    "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe"
  )
  $ChromePath = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
}
if (-not $ChromePath -or -not (Test-Path $ChromePath)) { throw "Chrome/Edge executable not found. Pass -ChromePath explicitly." }
New-Item -ItemType Directory -Force -Path $UserDataDir | Out-Null
Write-Host "Starting Chromium browser with dedicated AgentBridge CDP profile..."
Write-Host "Executable: $ChromePath"
Write-Host "CDP: http://127.0.0.1:$Port"
Write-Host "Profile: $UserDataDir"
Start-Process -FilePath $ChromePath -ArgumentList @(
  "--remote-debugging-port=$Port",
  "--user-data-dir=$UserDataDir",
  "--no-first-run",
  "--no-default-browser-check"
)
