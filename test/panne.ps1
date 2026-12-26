param([string]$what)
# TEMPORAIRE : cherche ce qui peut faire disparaître analysis.ts du bot installé. Machine jetable de GitHub seulement.
if (-not $env:GITHUB_ACTIONS) { throw 'Réservé aux machines jetables de GitHub.' }
$ErrorActionPreference = 'Continue'; $ProgressPreference = 'SilentlyContinue'
$app = "$env:LOCALAPPDATA\bot-trading"; $t = $env:RUNNER_TEMP; $from = "$t\Bot-de-trading"; $out = [Collections.Generic.List[string]]::new()
function Say([string]$x) { Write-Host "::notice title=Panne $what::$(($x -replace '%', '%25') -replace "`r|`n", ' ')" }
function Wait-End($p, [int]$s = 90) { if (-not $p.WaitForExit($s * 1000)) { taskkill /T /F /PID $p.Id | Out-Null; Say "arrêté après $s s" } }
git -c core.autocrlf=false archive --format=zip -o "$t\b.zip" HEAD INSTALLER-BOT-TRADING.bat package.json package-lock.json src deploy/windows
Expand-Archive "$t\b.zip" $from
$env:PSModulePath = [Environment]::GetEnvironmentVariable('PSModulePath', 'Machine')
Set-Content "$t\vide.txt" ''
$names = Get-ChildItem "$from\src" -Recurse -File | ForEach-Object { $_.FullName.Substring("$from\".Length) }
function Install([int]$n = 1) { Start-Process cmd.exe "/s /c `"`"$from\INSTALLER-BOT-TRADING.bat`"`"" -NoNewWindow -PassThru -RedirectStandardInput "$t\vide.txt" -RedirectStandardOutput "$t\o$n.txt" }
function Word([int]$n = 1) { ([IO.File]::ReadAllLines("$t\o$n.txt") | Where-Object { $_ -match 'Install.\.|ERREUR' } | Select-Object -First 1) }
function Look([string]$name, [int[]]$who = 1) {
  $lost = @($names | Where-Object { -not (Test-Path "$app\$_") })
  Push-Location $app
  $p = Start-Process "$app\node\node.exe" 'src/trading/index.ts' -NoNewWindow -PassThru -RedirectStandardOutput "$t\n1.txt" -RedirectStandardError "$t\n2.txt"
  $done = $p.WaitForExit(6000); if (-not $done) { Stop-Process -Id $p.Id -Force; Start-Sleep 1; Remove-Item "$app\data\trading\bot.lock" -ErrorAction SilentlyContinue }
  Pop-Location
  $e = if ($done) { [IO.File]::ReadAllLines("$t\n2.txt") | Where-Object { $_ -match '^Error|ERREUR' } | Select-Object -First 1 } else { 'le bot démarre' }
  Say "== $name | installateur : $(($who | ForEach-Object { Word $_ }) -join ' // ') | manquants : $($lost.Count) $($lost -join ', ') | bot : $e"
}
switch ($what) {
  'explorateur' {
    # Extraction comme « Extraire tout », dans un autre processus pour pouvoir l'arrêter.
    New-Item -ItemType Directory "$t\explo" | Out-Null
    $c = "`$s = New-Object -ComObject Shell.Application; `$s.NameSpace('$t\explo').CopyHere(`$s.NameSpace('$t\b.zip').Items(), 0x14); Start-Sleep 8"
    Wait-End (Start-Process powershell.exe "-NoProfile -STA -Command `"$c`"" -PassThru) 60
    $lost = @($names | Where-Object { -not (Test-Path "$t\explo\$_") }); Say "extraction par l'explorateur, $($names.Count) fichiers | manquants : $($lost.Count) $($lost -join ', ')"
  }
  'perdu' {
    Wait-End (Install); Look 'installation normale'
    Move-Item "$from\src\trading\analysis.ts" "$t\analysis.ts"; Wait-End (Install); Move-Item "$t\analysis.ts" "$from\src\trading\analysis.ts"; Look 'fichier perdu dans le dossier extrait'
    Wait-End (Install); Look 'réinstallation avec un dossier complet'
  }
  'tenu' {
    Wait-End (Install)
    foreach ($f in 'backtest.ts', 'bot.ts') {
      $h = [IO.File]::Open("$app\src\trading\$f", 'Open', 'Read', 'Read'); Wait-End (Install); $h.Close(); Look "ancien $f tenu par un autre programme"
      Wait-End (Install)
    }
  }
  default {
    $ms = [int]$what; Wait-End (Install)
    $a = Install 1; Start-Sleep -Milliseconds $ms; $b = Install 2; Wait-End $a; Wait-End $b 30; Look "deux installations à $ms ms" 1, 2
  }
}
exit 0
