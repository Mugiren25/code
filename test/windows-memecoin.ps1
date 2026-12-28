# Joue le rôle de l'utilisateur sur un vrai Windows avec le bot memecoin : installe depuis le zip, lance par le raccourci, met à jour, et provoque les pannes déjà vues.
# Lancé par GitHub (.github/workflows/windows.yml), sur une machine jetable, avec Windows PowerShell 5.1. Ne pas lancer sur son propre ordinateur.
# Jamais d'argent réel : faux-services.ts arrête le mode réel avant que Node lise le bot.
if (-not $env:GITHUB_ACTIONS) { throw 'Ce test ferme et réinstalle le bot : il est réservé aux machines jetables de GitHub.' }
$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch { }
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
Set-Location "$PSScriptRoot\.."
$report = New-Object Collections.Generic.List[string]; $script:bad = 0; $script:own = $false
$tmp = $env:RUNNER_TEMP; $app = "$env:LOCALAPPDATA\memecoin-bot"; $url = 'http://127.0.0.1:4173'; $journal = "$tmp\lancements.txt"
$from = "$tmp\Téléchargements (1)\PolarTrade"; $kit = "$from\deploy\windows"; $desk = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Bot memecoin'
$env:ESSAI_JOURNAL = $journal; $env:NODE_OPTIONS = "--import=$(([Uri]"$PSScriptRoot\faux-services.ts").AbsoluteUri)"

function Check([string]$name, [scriptblock]$test) {
  $t = Get-Date; $ok = $true
  try { $x = (& $test | Out-String).Trim() } catch { $ok = $false; $x = $_.Exception.Message; $script:bad++ }
  $line = "$(if ($ok) { 'ok' } else { '!!' }) $name ($([int]((Get-Date) - $t).TotalSeconds) s) $x"
  $report.Add($line); Write-Host $line
}
function Wait-For([int]$seconds, [scriptblock]$until) {
  $end = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $end) { try { $r = & $until; if ($r) { return $r } } catch { }; Start-Sleep -Milliseconds 500 }
  throw "rien après $seconds s"
}
# Lance un .bat comme un double-clic, avec ce que la personne tape, et rend ce que la fenêtre a affiché.
function Run-Bat([string]$line, [string]$typed = '') {
  [IO.File]::WriteAllText("$tmp\clavier.txt", $typed)
  $p = Start-Process cmd.exe "/s /c `"$line 2>&1`"" -NoNewWindow -PassThru -RedirectStandardInput "$tmp\clavier.txt" -RedirectStandardOutput "$tmp\fenetre.txt"
  $done = $p.WaitForExit(150000); if (-not $done) { taskkill /T /F /PID $p.Id | Out-Null; Start-Sleep 1 }
  $o = [IO.File]::ReadAllText("$tmp\fenetre.txt"); if (-not $done) { throw "toujours pas fini après 2 min 30 : $o" }
  $o
}
function Run-Action([string]$action) { Run-Bat "`"$app\run.bat`" $action" }
function Get-Version { [IO.File]::ReadAllText("$app\version.txt").Trim() }
# Empreinte de tout ce qui appartient à la personne.
function Get-Own {
  $files = @('.env', 'telegram.json', 'config.json', 'wallets.json') + @(Get-ChildItem "$app\data", "$app\data-live" -Recurse -File | Where-Object { $_.Name -ne 'bot.lock' } | ForEach-Object { $_.FullName.Substring($app.Length + 1) })
  ($files | ForEach-Object { "$_ $((Get-FileHash "$app\$_").Hash)" }) -join "`n"
}
# Réussie ou non, une installation ne touche à rien de ce qui appartient à la personne.
function Install([string]$typed = '') {
  $was = if ($script:own) { Get-Own }
  $o = Run-Bat "`"$from\INSTALLER-WINDOWS.bat`"" $typed
  if ($script:own -and (Get-Own) -ne $was) { throw "fichiers de la personne modifiés`n$was`n$(Get-Own)`n$o" }
  $o
}
# Programmes ouverts par un raccourci, dans l'ordre. « V » est le dossier de la version en place.
function Get-Launches([string]$action, [string]$exits = '') {
  Remove-Item $journal -ErrorAction SilentlyContinue; $env:ESSAI_SORTIES = $exits
  try { $o = Run-Action $action } finally { $env:ESSAI_SORTIES = '' }
  if (-not (Test-Path $journal)) { throw "rien n'a été lancé : $o" }
  ([IO.File]::ReadAllLines($journal) | ForEach-Object { $_.Replace((Get-Version), 'V') }) -join ' | '
}
# Le bot en place reste utilisable : le raccourci charge tous ses fichiers et le lance.
function Assert-Works { $l = Get-Launches 'start' '0'; if ($l -ne 'V/src/index.ts --verifier | V/src/index.ts') { throw "le bot ne se lance plus : $l" } }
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
function Get-Bot { Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.ExecutablePath -eq "$app\node\node.exe" } }
# Démarre par le raccourci du bureau et rend ce que la page du bot affiche.
function Start-Bot {
  Start-Process "$desk\1 Demarrer le bot.lnk"
  $s = Wait-For 60 { Invoke-RestMethod "$url/state" -TimeoutSec 5 }
  $line = (Get-Bot).CommandLine; if ($line -notlike "*$(Get-Version)/src/index.ts*" -or $line -like '*--real*' -or $s.real) { throw "mauvais programme : $line" }
  if ((Invoke-WebRequest $url -UseBasicParsing -TimeoutSec 5).Content -notmatch '<title>PolarTrade</title>') { throw 'page inattendue' }
  $s
}
function Write-Own([string]$path, [string]$text) { New-Item -ItemType Directory -Force (Split-Path "$app\$path") | Out-Null; [IO.File]::WriteAllText("$app\$path", $text) }

Check 'zip extrait' {
  # config.json n'est pas sur GitHub : deux adresses publiques de programmes Solana le remplacent.
  [IO.File]::WriteAllText("$PWD\config.json", '{"wallets":[{"address":"TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA","label":"essai 1"},{"address":"ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL","label":"essai 2"}]}')
  node deploy/zip.ts --memecoin "$tmp\PolarTrade.zip"; if ($LASTEXITCODE) { throw 'zip impossible' }
  New-Item -ItemType Directory $from | Out-Null; Expand-Archive "$tmp\PolarTrade.zip" $from
  $all = (Get-ChildItem $from -Recurse -File | ForEach-Object { $_.FullName.Substring($from.Length + 1) } | Sort-Object) -join ' '
  if ($all -ne 'config.json deploy\windows\bot.zip deploy\windows\install.ps1 deploy\windows\run.bat deploy\windows\start.ps1 INSTALLER-WINDOWS.bat TUTORIEL-MODE-REEL.html') { throw $all }
}
Check 'première installation, adresse RPC tapée au clavier' {
  if (Test-Path $app) { throw 'un bot est déjà là' }
  $o = Install "https://rpc.invalid/?api-key=faux`r`n`r`n"; if ($o -notmatch "Ouvre le dossier 'Bot memecoin'") { throw $o }
  if ([IO.File]::ReadAllText("$app\.env") -notmatch 'SOLANA_RPC_URL="https://rpc\.invalid/\?api-key=faux"') { throw 'adresse RPC pas enregistrée' }
  "Windows PowerShell $($PSVersionTable.PSVersion), Node $(& "$app\node\node.exe" --version)"
}
Check 'raccourcis' {
  $shell = New-Object -ComObject WScript.Shell
  $all = (Get-ChildItem $desk -Recurse -Filter *.lnk | ForEach-Object { $l = $shell.CreateShortcut($_.FullName); if ($l.TargetPath -ne "$app\run.bat" -or $l.WorkingDirectory -ne $app) { throw "$($_.Name) : $($l.TargetPath)" }; $l.Arguments } | Sort-Object) -join ' '
  if ($all -ne 'check panic report resume resume-real setup-real start start-real') { throw $all }
}
Check 'lancement par le raccourci' { $s = Start-Bot; if ($s.walletList.Count -ne 2) { throw "$($s.walletList.Count) wallets" }; "simulation, $($s.walletList.Count) wallets, $($s.equity) SOL fictifs" }
Check 'réinstaller pendant que le bot tourne est refusé' { $v = Get-Version; $o = Install; if ($o -notmatch 'tourne encore' -or (Get-Version) -ne $v) { throw $o } }
Check 'fermeture par la croix' {
  $n = [Fenetre]::Fermer('PolarTrade (simulation)'); if (-not $n) { throw 'fenêtre introuvable' }
  Wait-For 30 { -not (Get-Bot) } | Out-Null; if (Test-Path "$app\data\bot.lock") { throw 'arrêt pas propre : verrou restant' }
}
# À partir d'ici, le dossier contient tout ce qu'une personne peut y avoir. Aucune vraie clé.
Write-Own 'telegram.json' '{"temoin":1}'; Write-Own 'data-live\temoin.json' '{"temoin":2}'
Write-Own 'wallets.json' '{"minWallets":1,"wallets":[{"address":"TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA","label":"choisi sur la page"}]}'
Write-Own 'data\trades.jsonl' "{`"type`":`"close`",`"at`":1,`"pnlSol`":0.5,`"costSol`":1,`"name`":`"ESSAI`"}`n"; $script:own = $true

# Panne nº 1 : un fichier absent du dossier extrait. Rien ne doit être remplacé, et la fenêtre doit le dire.
foreach ($f in 'bot.zip', 'start.ps1', 'run.bat') {
  Check "$f absent du dossier extrait" {
    $v = Get-Version; Move-Item "$kit\$f" $tmp
    try { $o = Install } finally { Move-Item "$tmp\$f" $kit }
    if ($o -notmatch "incomplet : il manque $f" -or $o -match 'Installé' -or (Get-Version) -ne $v) { throw $o }; Assert-Works
  }
}
Check 'fichier du bot absent du zip' {
  $v = Get-Version; Copy-Item "$kit\bot.zip" $tmp
  $z = [IO.Compression.ZipFile]::Open("$kit\bot.zip", 'Update'); try { $z.GetEntry('src/engine.ts').Delete() } finally { $z.Dispose() }
  try { $o = Install } finally { Move-Item "$tmp\bot.zip" $kit -Force }
  if ($o -notmatch "engine\.ts" -or $o -notmatch "n'a donc rien remplacé" -or $o -match 'Installé' -or (Get-Version) -ne $v) { throw $o }; Assert-Works
}
Check 'bot lancé pendant l''installation' {
  $v = Get-Version; $n = @(Get-ChildItem $app -Directory -Filter 'bot-*').Count # une installation refusée peut avoir laissé un dossier
  $job = Start-Job { param($app, $n) while (@(Get-ChildItem $app -Directory -Filter 'bot-*').Count -le $n) { Start-Sleep -Milliseconds 100 }; [IO.File]::WriteAllText("$app\data\bot.lock", '1') } -ArgumentList $app, $n
  try { $o = Install } finally { Remove-Job $job -Force; Remove-Item "$app\data\bot.lock" -ErrorAction SilentlyContinue }
  if ($o -notmatch '3/5 Essai du bot[\s\S]*tourne encore' -or $o -match 'Installé' -or (Get-Version) -ne $v) { throw $o }; Assert-Works
}
# Panne nº 2 : un ancien fichier tenu ouvert par un autre programme. La mise à jour doit aller au bout.
Check 'mise à jour depuis l''ancienne disposition, un ancien fichier tenu par un autre programme' {
  # Les premières versions étaient directement dans le dossier du bot.
  Move-Item "$app\$(Get-Version)\*" $app -Force; Remove-Item "$app\bot-*" -Recurse; Remove-Item "$app\version.txt"; [IO.File]::WriteAllText("$app\start.ps1", "'ancien lanceur'")
  $h = [IO.File]::Open("$app\src\engine.ts", 'Open', 'Read', 'Read'); try { $o = Install } finally { $h.Close() }
  if ($o -notmatch 'Ouvre le dossier') { throw $o }; Assert-Works
}
Check 'fichier perdu après l''installation : chaque raccourci dit quoi faire' {
  $src = "$app\$(Get-Version)\src"; Remove-Item "$src\store.ts", "$src\market.ts", $journal
  foreach ($a in 'start', 'start-real', 'report', 'check', 'setup-real') { $o = Run-Action $a; if ($o -notmatch 'Un fichier du bot manque ou est abîmé\. Relance INSTALLER-WINDOWS\.bat[^\r\n]*') { throw "$a : $o" } }
  "« $($Matches[0]) »"
  $ran = @([IO.File]::ReadAllLines($journal) | Where-Object { $_ -notlike '*--verifier' }); if ($ran) { throw "lancé quand même : $ran" }
  Remove-Item "$app\start.ps1"; $o = Run-Action 'start'; if ($o -notmatch "Relance l'installation") { throw $o }
}
Check 'réparation, un fichier de la version en place tenu par un autre programme' {
  $v = Get-Version; $h = [IO.File]::Open("$app\$v\src\engine.ts", 'Open', 'Read', 'Read'); try { $o = Install } finally { $h.Close() }
  if ($o -notmatch 'Ouvre le dossier' -or (Get-Version) -eq $v) { throw $o }; Assert-Works
  # Le fichier tenu partira la prochaine fois. Il ne reste rien d'autre des anciennes versions.
  $left = (Get-ChildItem $app | Where-Object { $_.Name -ne $v } | ForEach-Object { $_.Name } | Sort-Object) -join ' '
  if ($left -ne ((@(Get-Version) + 'config.example.json config.json data data-live installation.lock node run.bat start.ps1 telegram.json version.txt wallets.json .env'.Split(' ') | Sort-Object) -join ' ')) { throw "il reste : $left" }
}
Check 'tous les raccourcis suivent la nouvelle version' {
  $want = @(
    @('start', '42,43,0', 'V/src/index.ts --verifier | V/src/index.ts | V/src/index.ts --verifier | V/src/index.ts --real | V/src/index.ts --verifier | V/src/index.ts'), # passage en réel puis retour, demandés depuis la page
    @('start-real', '', 'V/src/index.ts --verifier | V/src/index.ts --real'), @('setup-real', '', 'V/src/setup-real.ts --verifier | V/src/setup-real.ts'),
    @('check', '', 'V/src/check.ts --verifier | V/src/check.ts'), @('report', '', 'V/src/report.ts --verifier | V/src/report.ts'))
  foreach ($w in $want) { $l = Get-Launches $w[0] $w[1]; if ($l -ne $w[2]) { throw "$($w[0]) : $l" } }
  $o = Run-Action 'report'; if ($o -notmatch 'SIMULATION' -or $o -notmatch 'Trades terminés : 1 ') { throw $o }
}
Check 'relance après mise à jour, réglages et trades gardés' { $s = Start-Bot; if ($s.walletList[0].label -ne 'choisi sur la page' -or $s.closed -ne 1) { throw "$($s.walletList[0].label), $($s.closed) trade" }; "$($s.closed) trade terminé, $($s.equity) SOL fictifs" }

Write-Host "::notice title=Essai du bot memecoin sur Windows::$(($report | ForEach-Object { $_ -replace '%', '%25' -replace "`r", '' -replace "`n", ' / ' }) -join '%0A')"
exit $script:bad
