# Sculta Studio: start the viewer server (if not running) and open the viewer.
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
try { Invoke-RestMethod http://127.0.0.1:8770/api/ping -TimeoutSec 2 | Out-Null; Start-Process "http://127.0.0.1:8770/" }
catch { Start-Process python -ArgumentList "`"$root\studio\server.py`" --open" -WorkingDirectory $root -WindowStyle Minimized }
