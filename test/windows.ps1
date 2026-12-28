# Joue le rôle de l'utilisateur sur un vrai Windows : installe depuis le zip, lance par le raccourci, coupe, relance, met à jour.
# Lancé par GitHub (.github/workflows/windows.yml), sur une machine jetable. Ne pas lancer sur son propre ordinateur.
if (-not $env:GITHUB_ACTIONS) { throw 'Ce test ferme et réinstalle le bot : il est réservé aux machines jetables de GitHub.' }
$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'
$report = [Collections.Generic.List[string]]::new(); $script:bad = 0
$app = "$env:LOCALAPPDATA\bot-trading"; $data = "$app\data\trading"; $meme = "$env:LOCALAPPDATA\memecoin-bot"; $url = 'http://127.0.0.1:4175'
$from = "$env:RUNNER_TEMP\Téléchargements (1)\Bot-de-trading"; $lnk = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Bot de trading (demo).lnk'

function Check([string]$name, [scriptblock]$test) {
  $t = Get-Date; $ok = $true
  try { $x = (& $test | Out-String).Trim() } catch { $ok = $false; $x = $_.Exception.Message; $script:bad++ }
  $line = "$(if ($ok) { 'ok' } else { '!!' }) $name ($([int]((Get-Date) - $t).TotalSeconds) s) $x"
  $report.Add($line); Write-Host $line
}
function Wait-For([int]$seconds, [scriptblock]$until) {
  $end = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $end) { try { $r = & $until; if ($r) { return $r } } catch { }; Start-Sleep 1 }
  throw "rien après $seconds s"
}
# L'explorateur Windows ne transmet pas les modules de PowerShell 7, qui lance ce test : on part du même environnement que lui.
function As-Explorer([scriptblock]$run) {
  $mine = $env:PSModulePath; $env:PSModulePath = [Environment]::GetEnvironmentVariable('PSModulePath', 'Machine')
  try { & $run } finally { $env:PSModulePath = $mine }
}
Set-Content "$env:RUNNER_TEMP\vide.txt" ''
function Run-Bat([string]$line, [string]$to) { Start-Process cmd.exe "/s /c `"$line`"" -NoNewWindow -PassThru -RedirectStandardInput "$env:RUNNER_TEMP\vide.txt" -RedirectStandardOutput "$env:RUNNER_TEMP\$to.txt" }
function Read-End($process, [string]$from) { if (-not $process.WaitForExit(180000)) { throw 'toujours pas fini après 3 minutes' }; [IO.File]::ReadAllText("$env:RUNNER_TEMP\$from.txt") }
function Install { Read-End (Run-Bat "`"$from\INSTALLER-BOT-TRADING.bat`"" 'sortie') 'sortie' }
function Get-Version { [IO.File]::ReadAllText("$app\version.txt").Trim() }
function Test-Starts { Push-Location $app; try { & "$app\node\node.exe" "$(Get-Version)/src/trading/index.ts" --verifier 2>&1 | Out-Null; $LASTEXITCODE -eq 0 } finally { Pop-Location } }
# Le terminal de Windows 11 regroupe les fenêtres : on vise la bonne par son titre, comme un clic sur sa croix.
Add-Type -TypeDefinition @'
using System; using System.Text; using System.Runtime.InteropServices;
public static class Fenetre {
  delegate bool Cb(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(Cb cb, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  public static int Fermer(string titre) {
    int n = 0;
    EnumWindows((h, l) => { var s = new StringBuilder(256); GetWindowText(h, s, 256); if (IsWindowVisible(h) && s.ToString().Contains(titre)) { PostMessage(h, 0x10, IntPtr.Zero, IntPtr.Zero); n++; } return true; }, IntPtr.Zero);
    return n;
  }
}
'@
function Close-Window { $n = [Fenetre]::Fermer('Bot de trading (demo)'); if (-not $n) { throw 'fenêtre introuvable' }; "$n fenêtre(s) fermée(s)" }
function Get-Bot { Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.ExecutablePath -eq "$app\node\node.exe" } }
function Get-State([string]$path = 'state') {
  $code = [IO.File]::ReadAllText("$data\code.txt").Trim()
  $page = Invoke-WebRequest "$url/ouvrir/$code" -SessionVariable s -TimeoutSec 10
  if ($page.Content -notmatch 'Bot de trading') { throw 'page inattendue' }
  Invoke-RestMethod "$url/$path" -WebSession $s -TimeoutSec 60
}
function Start-Bot { As-Explorer { Start-Process $lnk }; Wait-For 60 { (Invoke-WebRequest $url -SkipHttpErrorCheck -TimeoutSec 5).StatusCode -eq 401 } | Out-Null }

New-Item -ItemType Directory -Force "$meme\data", $from | Out-Null
Set-Content "$meme\config.json" '{"temoin":1}'; Set-Content "$meme\data\state.json" '{"temoin":2}'
$before = (Get-ChildItem $meme -Recurse -File | Get-FileHash).Hash -join ''

Check 'zip extrait' {
  node deploy/zip.ts "$env:RUNNER_TEMP\Bot-de-trading.zip"; if ($LASTEXITCODE) { throw 'zip impossible' }
  Expand-Archive "$env:RUNNER_TEMP\Bot-de-trading.zip" $from
  "$([int]((Get-Item "$env:RUNNER_TEMP\Bot-de-trading.zip").Length / 1KB)) Ko"
}
Check 'installation' { $o = As-Explorer { Install }; if ($o -notmatch 'Double-clique') { throw $o }; & "$app\node\node.exe" --version }
Check 'raccourci' {
  $l = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk)
  if ($l.TargetPath -ne "$app\run.bat" -or $l.Arguments -ne 'trading' -or $l.WorkingDirectory -ne $app) { throw "$($l.TargetPath) $($l.Arguments) $($l.WorkingDirectory)" }
}
Check 'bot memecoin intact' { if (((Get-ChildItem $meme -Recurse -File | Get-FileHash).Hash -join '') -ne $before) { throw 'modifié' } }
Check 'lancement par le raccourci' { Start-Bot }
$first = Get-Date
Check 'prix chargés et examen passé' {
  $s = Wait-For 200 { $x = Get-State; if ($x.ready -and $x.exam) { $x } }; $script:since = $s.since
  if ($s.rules.Count -ne 2 -or $s.exam.bots.Count -ne 2) { throw "$($s.rules.Count) bots, $($s.exam.bots.Count) examens" }
  "$(@($s.markets | Where-Object { $_.price }).Count) marchés sur 11, $(($s.exam.bots | ForEach-Object { "bot $($_.bot) : $($_.normal.n) trades, réussi $($_.ok)" }) -join ', '), compte $($s.equity)"
}
Check 'test du passé' { $o = Wait-For 200 { $r = Get-State 'report'; if ($r.figures) { $r } }; if ($o.starts.Count -lt 5 -or $o.figures.Count -ne 2) { throw "$($o.starts.Count) départs, $($o.figures.Count) bots" }; "$($o.trades) trades, $($o.starts.Count) départs, verdict $($o.verdict)" }
Check 'fenêtre' { $w = @(Get-Process | Where-Object { $_.MainWindowTitle -like '*Bot de trading*' }); if (-not $w) { throw 'aucune' }; ($w | ForEach-Object { "$($_.ProcessName) : $($_.MainWindowTitle)" }) -join ', ' }
Check 'mise en veille bloquée' { $o = powercfg /requests | Out-String; if ($o -notmatch 'powershell') { throw $o } }
Check 'navigateur ouvert' { $b = Get-Process msedge, chrome, firefox -ErrorAction SilentlyContinue | Select-Object -First 1; if (-not $b) { throw 'aucun' }; $b.ProcessName }
Check 'réinstaller pendant que le bot tourne est refusé' { $o = Install; if ($o -notmatch 'tourne encore') { throw $o } }
Check 'deuxième lancement refusé' { $id = (Get-Bot).ProcessId; As-Explorer { Start-Process $lnk }; Start-Sleep 12; $now = @(Get-Bot).ProcessId; if ("$now" -ne "$id") { throw "$id puis $now" }; (Get-State).ready }
Check 'page dans Edge' {
  $code = [IO.File]::ReadAllText("$data\code.txt").Trim(); $edge = "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"; $dom = "$env:RUNNER_TEMP\page.html"
  Start-Process $edge "--headless=new --disable-gpu --user-data-dir=`"$env:RUNNER_TEMP\edge`" --virtual-time-budget=8000 --dump-dom $url/ouvrir/$code#rapide" -Wait -RedirectStandardOutput $dom
  $text = [IO.File]::ReadAllText($dom)
  foreach ($word in 'Compte fictif', '11 marchés sur 11 prêts', 'Bitcoin', 'Le signal : la bougie d''élan', 'Examen réussi', 'Frais doublés, depuis 2025', 'Et avec un autre départ') { if (-not $text.Contains($word)) { throw "« $word » absent" } }
  if ($text -match '<div id="err"[^>]*display: ?block[^>]*>([^<]*)') { throw "message d'erreur affiché : $($Matches[1])" }
  $marches = [regex]::Matches($text, '<button data-m="\w+"').Count; $actus = [regex]::Matches($text, '<a href="https:').Count
  if ($marches -ne 11 -or -not $actus) { throw "$marches marchés et $actus actualités" }
  "$marches marchés et $actus actualités affichés"
}
Check 'compte lent' { $l = Get-State 'lent/state'; if ($l.problem -or $l.start -ne 10000 -or $l.markets.Count -ne 10) { throw "$($l.problem) $($l.start) $($l.markets.Count)" }; if (-not (Test-Path "$data\lent.json")) { throw 'pas enregistré' }; "$(@($l.markets | Where-Object { $_.line }).Count) lignes d'achat sur 10, compte $($l.equity)" }
Check 'écrans du terminal' {
  foreach ($v in 'terminal', 't/gains', 't/correlations') { Get-State $v | Out-Null }
  # Sources des autres : une panne chez elles n'est pas une panne du bot, elle est seulement notée.
  $down = foreach ($v in 't/titres', 't/globe', 't/annonces', 't/chiffres', 't/taux', 't/courbe', 't/cot', 't/surface?coin=BTC', 't/ordres?market=btc', 't/repartition?market=or', 't/saisons?market=or', 't/pays?code=FR') { try { Get-State $v | Out-Null } catch { "$v : $($_.ErrorDetails.Message)" } }
  if ($down) { "injoignable : $($down -join ', ')" } else { '12 sources sur 12' }
}
Check 'coupure brutale puis reprise seule' {
  Start-Sleep ([Math]::Max(0, 35 - ((Get-Date) - $first).TotalSeconds))
  $id = (Get-Bot).ProcessId; Stop-Process -Id $id -Force
  $n = Wait-For 60 { $p = Get-Bot; if ($p -and $p.ProcessId -ne $id) { $p } }
  $s = Wait-For 200 { $x = Get-State; if ($x.ready) { $x } }
  if ($s.since -ne $script:since) { throw 'historique perdu' }
}
Check 'fermeture par la croix' {
  $n = Close-Window; Wait-For 30 { -not (Get-Bot) } | Out-Null; Start-Sleep 12
  if (Get-Bot) { throw 'le bot est revenu tout seul' }
  if ((Test-Path "$data\bot.lock") -or (Test-Path "$data\en-marche")) { throw 'arrêt pas propre : verrou ou trace restante' }
  $n
}
Check 'journal sans code d''accès' { $j = [IO.File]::ReadAllText("$data\journal.txt"); if ($j.Contains([IO.File]::ReadAllText("$data\code.txt").Trim())) { throw 'code présent' }; if ($j -notmatch 'arrêté sans prévenir') { throw 'coupure absente du journal' }; "$(@($j -split "`n").Count) lignes" }
# Installations qui se passent mal : la version en place doit rester utilisable, et la fenêtre dire quoi faire.
Check 'dossier extrait incomplet' {
  $v = Get-Version; $bot = "$from\deploy\windows\bot.zip"; Move-Item $bot "$env:RUNNER_TEMP\bot.zip"
  try { $o = Install } finally { Move-Item "$env:RUNNER_TEMP\bot.zip" $bot }
  if ($o -notmatch 'incomplet' -or (Get-Version) -ne $v -or -not (Test-Starts)) { throw $o }
}
Check 'fichier retiré par un antivirus pendant l''installation' {
  $v = Get-Version
  $av = Start-Job { param($app, $v) while ($true) { try { Get-ChildItem "$app\bot-*\src\trading\analysis.ts" | Where-Object { $_.FullName -notlike "*$v*" } | ForEach-Object { Remove-Item $_.FullName -Force -ErrorAction Stop; exit } } catch { }; Start-Sleep -Milliseconds 20 } } -ArgumentList $app, $v
  try { $o = As-Explorer { Install } } finally { Remove-Job $av -Force }
  if ($o -notmatch 'analysis\.ts' -or (Get-Version) -ne $v -or -not (Test-Starts)) { throw $o }
}
Check 'fichier tenu par un autre programme' {
  $v = Get-Version; $h = [IO.File]::Open("$app\$v\src\trading\backtest.ts", 'Open', 'Read', 'Read')
  try { $o = As-Explorer { Install } } finally { $h.Close() }
  if ($o -notmatch 'Double-clique' -or (Get-Version) -eq $v -or -not (Test-Starts)) { throw $o }
}
Check 'deux installations en même temps' {
  $one = As-Explorer { Run-Bat "`"$from\INSTALLER-BOT-TRADING.bat`"" 'premiere' }
  Wait-For 30 { try { [IO.File]::Open("$app\installation.lock", 'Open', 'ReadWrite', 'None').Close(); $false } catch [IO.IOException] { $true } } | Out-Null
  $two = As-Explorer { Install }; $o = Read-End $one 'premiere'
  if ($two -notmatch 'déjà en cours' -or $o -notmatch 'Double-clique' -or -not (Test-Starts)) { throw "$o /// $two" }
}
Check 'fichier perdu après l''installation' {
  Remove-Item "$app\$(Get-Version)\src\trading\analysis.ts"
  $o = As-Explorer { Read-End (Run-Bat "`"$app\run.bat`" trading" 'lancement') 'lancement' }
  if ($o -notmatch 'Relance INSTALLER-BOT-TRADING\.bat' -or (Get-Bot)) { throw $o }
}
Check 'réparation et mise à jour depuis l''ancienne disposition, lancées depuis PowerShell 7' {
  # Les premières versions étaient directement dans le dossier du bot.
  Remove-Item "$app\version.txt"; New-Item -ItemType Directory "$app\src\trading", "$app\node_modules\zod" | Out-Null; 'src\trading\bot.ts', 'node_modules\zod\index.js', 'package.json', 'package-lock.json' | ForEach-Object { Set-Content "$app\$_" '{}' }
  Remove-Item "$app\node" -Recurse -Force # pour télécharger Node une deuxième fois
  $h = (Get-FileHash "$data\code.txt").Hash; $o = Install
  if ($o -notmatch 'Double-clique') { throw $o }
  if ((Get-FileHash "$data\code.txt").Hash -ne $h) { throw 'code changé' }
  $left = (Get-ChildItem $app).Name -join ' '; if ($left -ne "$(Get-Version) data node installation.lock run.bat start.ps1 version.txt") { throw "il reste : $left" }
}
Check 'relance après mise à jour' { if (Get-Bot) { throw 'le bot tournait encore' }; Start-Bot; $s = Wait-For 200 { $x = Get-State; if ($x.ready) { $x } }; if ($s.since -ne $script:since) { throw 'historique perdu' } }

Write-Host "::notice title=Essai sur Windows::$(($report | ForEach-Object { $_ -replace '%', '%25' -replace "`r", '' -replace "`n", ' / ' }) -join '%0A')"
exit $script:bad
