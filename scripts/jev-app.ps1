# Start the desktop app with Jev answering typed requests. See docs/jev.md.
# The key is read from your Windows user settings and never printed.
#
#   .\scripts\jev-app.ps1          the request and the names of controls only
#   .\scripts\jev-app.ps1 -Sight   also a picture of the screen, when the
#                                  list of controls is empty or lacks the one
#                                  that is needed
#
# When the app closes, this terminal is put back as it was: the key and the
# Jev setting don't stay behind for the next command you type.
param([switch]$Sight)
$key = [Environment]::GetEnvironmentVariable('TYPESAFE_API_KEY', 'User')
if (-not $key) { $key = $env:TYPESAFE_API_KEY }
if (-not $key -or -not $key.Trim()) {
  Write-Host 'Set TYPESAFE_API_KEY in your Windows user settings first.'
  exit 2
}
$before = @{ key = $env:TYPESAFE_API_KEY; jev = $env:OPENSKY_JEV }
Push-Location (Split-Path $PSScriptRoot -Parent)
try {
  $env:TYPESAFE_API_KEY = $key
  $env:OPENSKY_JEV = if ($Sight) { 'sight' } else { '1' }
  if ($Sight) {
    Write-Host 'Starting Opensky with Jev. TypeSafe gets your request and the names of controls, and may get a picture of your screen.'
  } else {
    Write-Host 'Starting Opensky with Jev. TypeSafe gets your request and the names of controls. No picture.'
  }
  Write-Host 'Press Ctrl+C here to stop it.'
  npm start
} finally {
  $env:TYPESAFE_API_KEY = $before.key
  $env:OPENSKY_JEV = $before.jev
  Pop-Location
}
