# Lance une action du bot : start, report, panic, resume, check, setup-real, start-real, resume-real, trading.
param([string]$action = 'start')
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch { }
Set-Location $PSScriptRoot
$node = Join-Path $PSScriptRoot 'node/node.exe'
$real = $action -like '*-real'
$data = Join-Path $PSScriptRoot $(if ($real) { 'data-live' } else { 'data' })
$state = Join-Path $data 'state.json'
$botArgs = @()
if ($real) { $botArgs += '--real'; $action = $action -replace '-real$', '' }
function Test-Running([string]$dir = $data) { $lock = Join-Path $dir 'bot.lock'; (Test-Path $lock) -and ((Get-Date) - (Get-Item $lock).LastWriteTime).TotalSeconds -lt 60 }
# Rend le programme à lancer dans la version en place (version.txt). Il est d'abord chargé à blanc : un fichier perdu donne un message simple.
function Get-Program([string]$name) {
  $works = $false
  try { $path = "$([IO.File]::ReadAllText((Join-Path $PSScriptRoot 'version.txt')).Trim())/src/$name"; & $node $path --verifier | Out-Null; $works = $LASTEXITCODE -eq 0 } catch { }
  if ($works) { return $path }
  $repair = if ($name -like 'trading/*') { 'INSTALLER-BOT-TRADING.bat : il répare le bot et garde ton compte.' } else { 'INSTALLER-WINDOWS.bat : il répare le bot et garde tes clés, tes réglages et tes trades.' }
  Write-Host "`nUn fichier du bot manque ou est abîmé. Relance $repair`nSi ça recommence, envoie une photo de cette fenêtre à Claude." -ForegroundColor Yellow
  exit 1
}

switch ($action) {
  'report' {
    $program = Get-Program 'report.ts'
    & $node $program
    if (Test-Path (Join-Path $PSScriptRoot 'data-live/trades.jsonl')) { Write-Host ''; & $node $program --real }
  }
  'setup' { $program = Get-Program 'setup-real.ts'; & $node $program }
  'check' { $program = Get-Program 'check.ts'; & $node $program }
  'panic' {
    # Arrête la simulation et le mode réel : dans l'urgence, on ne choisit pas.
    $running = @('data', 'data-live') | ForEach-Object { Join-Path $PSScriptRoot $_ } | Where-Object { Test-Running $_ }
    if (-not $running) { Write-Host "Le bot ne tourne pas : démarre-le d'abord."; break }
    $running | ForEach-Object { New-Item -ItemType File -Force (Join-Path $_ 'STOP') | Out-Null }
    Write-Host 'Demande envoyée. Regarde la fenêtre du bot.'
  }
  'resume' {
    if (Test-Running) { Write-Host "Ferme d'abord la fenêtre du bot, attends une minute, puis relance ce raccourci."; break }
    if (-not (Test-Path $state)) { Write-Host "Le bot n'a encore jamais tourné."; break }
    $text = [IO.File]::ReadAllText($state) -replace '"paused": true', '"paused": false'
    [IO.File]::WriteAllText($state, $text, (New-Object Text.UTF8Encoding $false))
    Write-Host 'Achats réactivés. Tu peux redémarrer le bot.'
  }
  { $_ -in 'start', 'trading' } {
    $name = if ($action -eq 'trading') { 'trading/index.ts' } else { 'index.ts' }
    $program = Get-Program $name
    if ($action -eq 'trading') {
      try { $host.UI.RawUI.WindowTitle = 'Bot de trading (demo)' } catch { }
      # Les alertes partent sur le téléphone déjà relié au bot memecoin, sans copier son token.
      $phone = Join-Path $env:LOCALAPPDATA 'memecoin-bot/telegram.json'
      if (-not (Test-Path (Join-Path $PSScriptRoot 'telegram.json')) -and (Test-Path $phone)) { $env:TRADING_PHONE = $phone }
    }
    if ($real) { $host.UI.RawUI.WindowTitle = 'PolarTrade - ARGENT REEL'; Write-Host 'ARGENT RÉEL' -ForegroundColor Red }
    try {
      # Empêche la mise en veille tant que cette fenêtre est ouverte, et désactive la sélection
      # à la souris, qui mettrait le bot en pause sans prévenir.
      Add-Type -Namespace Win -Name Api -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f); [DllImport("kernel32.dll")] public static extern IntPtr GetStdHandle(int n); [DllImport("kernel32.dll")] public static extern bool GetConsoleMode(IntPtr h, out uint m); [DllImport("kernel32.dll")] public static extern bool SetConsoleMode(IntPtr h, uint m);'
      [Win.Api]::SetThreadExecutionState([uint32]2147483649) | Out-Null
      $h = [Win.Api]::GetStdHandle(-10); $mode = [uint32]0
      if ([Win.Api]::GetConsoleMode($h, [ref]$mode)) { [Win.Api]::SetConsoleMode($h, [uint32](($mode -band 0xFFFFFFBFL) -bor 0x80)) | Out-Null }
    } catch { Write-Host "Attention : la mise en veille de l'ordinateur arrêtera le bot." }
    Write-Host 'Laisse cette fenêtre ouverte. Pour arrêter le bot : Ctrl+C, ou ferme-la.'
    if ($action -eq 'start') { $env:BOT_SWITCH = '1' } # la page peut demander de changer de mode
    $env:BOT_OPEN = '1' # ouvre le tableau de bord dans le navigateur, au premier démarrage seulement
    while ($true) {
      $began = Get-Date
      & $node $program @botArgs
      if ($LASTEXITCODE -eq 0) { break }
      if ($LASTEXITCODE -eq 42 -or $LASTEXITCODE -eq 43) {
        $botArgs = @()
        if ($LASTEXITCODE -eq 42) { $botArgs += '--real'; Write-Host 'ARGENT RÉEL' -ForegroundColor Red } else { Write-Host 'Retour en simulation.' }
        try { $host.UI.RawUI.WindowTitle = $(if ($LASTEXITCODE -eq 42) { 'PolarTrade - ARGENT REEL' } else { 'PolarTrade (simulation)' }) } catch { }
        $env:BOT_OPEN = '1'
        $program = Get-Program $name
        continue
      }
      if (((Get-Date) - $began).TotalSeconds -lt 30) { Write-Host 'Le bot ne démarre pas. Lis le message ci-dessus.'; break }
      Write-Host 'Le bot s''est arrêté. Nouvel essai dans 10 secondes...'
      $env:BOT_OPEN = '0'
      Start-Sleep 10
      $program = Get-Program $name # un fichier a pu se perdre pendant que le bot tournait
    }
  }
  default { Write-Host "Action inconnue : $action" }
}
