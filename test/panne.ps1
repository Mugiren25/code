# TEMPORAIRE : cherche ce qui peut faire disparaître analysis.ts du bot installé. Machine jetable de GitHub seulement.
if (-not $env:GITHUB_ACTIONS) { throw 'Réservé aux machines jetables de GitHub.' }
$ErrorActionPreference = 'Continue'; $ProgressPreference = 'SilentlyContinue'
$app = "$env:LOCALAPPDATA\bot-trading"; $t = $env:RUNNER_TEMP; $from = "$t\Bot-de-trading"; $out = [Collections.Generic.List[string]]::new()
function Say([string]$x) { $out.Add($x); Write-Host $x }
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
# 1. Extraction par l'explorateur Windows, comme « Extraire tout »
$shell = New-Object -ComObject Shell.Application; New-Item -ItemType Directory "$t\explo" | Out-Null
$shell.NameSpace("$t\explo").CopyHere($shell.NameSpace("$t\b.zip").Items(), 0x14); Start-Sleep 5
$lost = @($names | Where-Object { -not (Test-Path "$t\explo\$_") }); Say "== extraction par l'explorateur | manquants : $($lost.Count) $($lost -join ', ')"
# 2. Installation normale
(Install).WaitForExit(); Look 'installation normale'
# 3. Un fichier absent du dossier extrait
Move-Item "$from\src\trading\analysis.ts" "$t\analysis.ts"; (Install).WaitForExit(); Move-Item "$t\analysis.ts" "$from\src\trading\analysis.ts"; Look 'fichier perdu dans le dossier extrait'
(Install).WaitForExit(); Look 'réinstallation avec un dossier complet'
# 4. Un ancien fichier tenu ouvert par un autre programme
foreach ($f in 'backtest.ts', 'bot.ts') {
  $h = [IO.File]::Open("$app\src\trading\$f", 'Open', 'Read', 'Read'); (Install).WaitForExit(); $h.Close(); Look "ancien $f tenu par un autre programme"
  (Install).WaitForExit()
}
# 5. Deux installations lancées presque en même temps
foreach ($ms in 0, 60, 120, 200, 300, 450, 700) {
  $a = Install 1; Start-Sleep -Milliseconds $ms; $b = Install 2; $a.WaitForExit(); $b.WaitForExit(); Look "deux installations à $ms ms" 1, 2
  (Install).WaitForExit()
}
Write-Host "::notice title=Panne::$(($out | ForEach-Object { $_ -replace '%', '%25' -replace "`r|`n", ' ' }) -join '%0A')"
exit 0
