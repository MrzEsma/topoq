# Creates Desktop + Startup shortcuts that launch VoiceTyper without a console
# window (directly via electron.exe). Run from an elevated-or-normal PowerShell:
#   powershell -ExecutionPolicy Bypass -File scripts\make-shortcuts.ps1
#   powershell -ExecutionPolicy Bypass -File scripts\make-shortcuts.ps1 -Remove
param(
  [switch]$Remove
)

$project = Split-Path -Parent $PSScriptRoot
$electron = Join-Path $project 'node_modules\electron\dist\electron.exe'
$icon = Join-Path $project 'assets\icon.ico'
$desktopLnk = Join-Path ([Environment]::GetFolderPath('Desktop')) 'VoiceTyper.lnk'
$startupLnk = Join-Path ($env:APPDATA + '\Microsoft\Windows\Start Menu\Programs\Startup') 'VoiceTyper.lnk'

if ($Remove) {
  Remove-Item $desktopLnk, $startupLnk -ErrorAction SilentlyContinue
  Write-Host 'shortcuts removed.'
  exit 0
}

if (-not (Test-Path $electron)) {
  Write-Error "electron.exe not found at $electron - run 'npm install' first."
  exit 1
}

$shell = New-Object -ComObject WScript.Shell
foreach ($lnk in @($desktopLnk, $startupLnk)) {
  $sc = $shell.CreateShortcut($lnk)
  $sc.TargetPath = $electron
  $sc.Arguments = '"' + $project + '"'
  $sc.WorkingDirectory = $project
  $sc.IconLocation = if (Test-Path $icon) { "$icon,0" } else { "$electron,0" }
  $sc.Description = 'تایپ صوتی — دکمه شناور'
  $sc.Save()
  Write-Host "created: $lnk"
}
Write-Host 'done — VoiceTyper starts with Windows (delete the Startup shortcut to disable).'
