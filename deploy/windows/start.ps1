# Lance une action du bot : start, report, panic, resume, check.
param([string]$action = 'start')
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch { }
Set-Location $PSScriptRoot
$node = Join-Path $PSScriptRoot 'node/node.exe'
$state = Join-Path $PSScriptRoot 'data/state.json'
$lock = Join-Path $PSScriptRoot 'data/bot.lock'
function Test-Running { (Test-Path $lock) -and ((Get-Date) - (Get-Item $lock).LastWriteTime).TotalSeconds -lt 60 }

switch ($action) {
  'report' { & $node src/report.ts }
  'check' { & $node src/check.ts }
  'panic' {
    if (-not (Test-Running)) { Write-Host "Le bot ne tourne pas : démarre-le d'abord."; break }
    New-Item -ItemType File -Force (Join-Path $PSScriptRoot 'data/STOP') | Out-Null
    Write-Host 'Demande envoyée. Regarde la fenêtre du bot.'
  }
  'resume' {
    if (Test-Running) { Write-Host "Ferme d'abord la fenêtre du bot, attends une minute, puis relance ce raccourci."; break }
    if (-not (Test-Path $state)) { Write-Host "Le bot n'a encore jamais tourné."; break }
    $text = [IO.File]::ReadAllText($state) -replace '"paused": true', '"paused": false'
    [IO.File]::WriteAllText($state, $text, (New-Object Text.UTF8Encoding $false))
    Write-Host 'Achats réactivés. Tu peux redémarrer le bot.'
  }
  'start' {
    try {
      # Empêche la mise en veille tant que cette fenêtre est ouverte, et désactive la sélection
      # à la souris, qui mettrait le bot en pause sans prévenir.
      Add-Type -Namespace Win -Name Api -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f); [DllImport("kernel32.dll")] public static extern IntPtr GetStdHandle(int n); [DllImport("kernel32.dll")] public static extern bool GetConsoleMode(IntPtr h, out uint m); [DllImport("kernel32.dll")] public static extern bool SetConsoleMode(IntPtr h, uint m);'
      [Win.Api]::SetThreadExecutionState([uint32]2147483649) | Out-Null
      $h = [Win.Api]::GetStdHandle(-10); $mode = [uint32]0
      if ([Win.Api]::GetConsoleMode($h, [ref]$mode)) { [Win.Api]::SetConsoleMode($h, [uint32](($mode -band 0xFFFFFFBFL) -bor 0x80)) | Out-Null }
    } catch { Write-Host "Attention : la mise en veille de l'ordinateur arrêtera le bot." }
    Write-Host 'Laisse cette fenêtre ouverte. Pour arrêter le bot : Ctrl+C, ou ferme-la.'
    while ($true) {
      $began = Get-Date
      & $node src/index.ts
      if ($LASTEXITCODE -eq 0) { break }
      if (((Get-Date) - $began).TotalSeconds -lt 30) { Write-Host 'Le bot ne démarre pas. Lis le message ci-dessus.'; break }
      Write-Host 'Le bot s''est arrêté. Nouvel essai dans 10 secondes...'
      Start-Sleep 10
    }
  }
  default { Write-Host "Action inconnue : $action" }
}
