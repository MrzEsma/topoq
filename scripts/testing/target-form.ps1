# E2E typing target: a focused topmost WinForms textbox shown for N seconds,
# then its content is dumped to a file. The dictation typer injects keystrokes
# into the FOREGROUND window, so this form must be the foreground while
# recording (spawn it, AppActivate it, then start recording).
#   powershell -File scripts\testing\target-form.ps1 -Seconds 45 [-OutFile path]
param(
  [int]$Seconds = 45,
  [string]$OutFile = "$env:TEMP\vt-target.txt"
)
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$f = New-Object System.Windows.Forms.Form
$f.Text = 'VT E2E Target - dont touch'
$f.TopMost = $true
$f.Width = 750
$f.Height = 220
$f.StartPosition = 'CenterScreen'
$f.FormBorderStyle = 'FixedDialog'
$t = New-Object System.Windows.Forms.TextBox
$t.Multiline = $true
$t.Dock = 'Fill'
$t.Font = New-Object System.Drawing.Font('Tahoma', 14)
$f.Controls.Add($t)
$f.Add_Shown({ $t.Focus() })
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = $Seconds * 1000
$timer.Add_Tick({
  [System.IO.File]::WriteAllText($OutFile, $t.Text, [System.Text.Encoding]::UTF8)
  $f.Close()
})
$timer.Start()
[System.Windows.Forms.Application]::Run($f)
