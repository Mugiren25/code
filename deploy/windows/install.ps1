# Installe ou met a jour le bot pour l'utilisateur courant, sans droits administrateur.
# Garde .env, telegram.json, config.json, wallets.json, data et data-live s'ils existent deja.
# -Trading : installe le bot de trading (demo) dans son propre dossier, sans cle et sans toucher au bot memecoin.
param([switch]$Trading)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch { }
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

$src = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$app = Join-Path $env:LOCALAPPDATA $(if ($Trading) { 'bot-trading' } else { 'memecoin-bot' })
$steps = if ($Trading) { 3 } else { 5 }
# Tout ce que start.ps1 peut lancer.
$programs = if ($Trading) { 'trading/index.ts' } else { 'index.ts', 'report.ts', 'check.ts', 'setup-real.ts' }
$nodeDir = Join-Path $app 'node'
$node = Join-Path $nodeDir 'node.exe'
$envFile = Join-Path $app '.env'
$zip = Join-Path $PSScriptRoot 'bot.zip'

function Ask([string]$question) {
  $v = Read-Host $question
  if ($null -eq $v) { return '' }
  return ($v -replace '[\s"\p{C}]', '')
}
function Ask-Rpc {
  while ($true) {
    $v = Ask 'Colle ton adresse RPC Solana (https://...), ou Entrée pour quitter'
    if ($v -eq '') { throw "Installation arrêtée. Relance ce fichier quand tu auras ton adresse RPC." }
    if ($v -match '^https://\S+\.\S+') { return $v }
    Write-Host "L'adresse doit commencer par https://" -ForegroundColor Yellow
  }
}
function Write-Text([string]$path, [string]$text) {
  [IO.File]::WriteAllText($path, $text, (New-Object Text.UTF8Encoding $false))
}
function Assert-Stopped {
  foreach ($lock in "$app/data/bot.lock", "$app/data-live/bot.lock", "$app/data/trading/bot.lock") {
    if ((Test-Path $lock) -and ((Get-Date) - (Get-Item $lock).LastWriteTime).TotalSeconds -lt 60) {
      throw "Le bot tourne encore. Ferme sa fenêtre, attends une minute, puis relance l'installation."
    }
  }
}

try {
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  if ($Trading) { Write-Host "`nBot de trading : DÉMO, argent fictif, aucune clé demandée.`n" -ForegroundColor Cyan }
  else { Write-Host "`nBot memecoin : SIMULATION, aucun argent réel, aucune clé de wallet.`n" -ForegroundColor Cyan }
  if (-not $Trading -and -not (Test-Path "$app/config.json") -and -not (Test-Path "$src/config.json")) {
    throw "config.json est absent. Il est dans le zip envoyé par Claude, pas sur GitHub."
  }
  Assert-Stopped
  New-Item -ItemType Directory -Force $app, "$app/data" | Out-Null
  foreach ($file in 'bot.zip', 'start.ps1', 'run.bat') {
    if (-not (Test-Path -LiteralPath (Join-Path $PSScriptRoot $file))) { throw "Le dossier extrait est incomplet : il manque $file.`nSupprime ce dossier, refais « Extraire tout » sur le zip, puis relance." }
  }
  try { $only = [IO.File]::Open("$app/installation.lock", 'OpenOrCreate', 'ReadWrite', 'None') } catch { throw 'Une installation est déjà en cours dans une autre fenêtre. Laisse-la finir.' }

  Write-Host "1/$steps Node.js (site officiel, somme de contrôle vérifiée)"
  if (-not (Test-Path $node)) {
    $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64' -or $env:PROCESSOR_ARCHITEW6432 -eq 'ARM64') { 'arm64' } else { 'x64' }
    $base = 'https://nodejs.org/dist/latest-v22.x'
    $tmp = Join-Path $app 'tmp'
    if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force }
    New-Item -ItemType Directory $tmp | Out-Null
    Invoke-WebRequest -UseBasicParsing "$base/SHASUMS256.txt" -OutFile "$tmp/sums.txt"
    $m = [regex]::Match([IO.File]::ReadAllText("$tmp/sums.txt"), "([0-9a-f]{64})\s+(node-v22[\d.]+-win-$arch)\.zip")
    if (-not $m.Success) { throw 'Version de Node introuvable.' }
    Invoke-WebRequest -UseBasicParsing "$base/$($m.Groups[2].Value).zip" -OutFile "$tmp/node.zip"
    # Get-FileHash manque quand ce script est lancé depuis PowerShell 7.
    $file = [IO.File]::OpenRead("$tmp/node.zip")
    try { $sum = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($file)) -replace '-' } finally { $file.Close() }
    if ($sum -ne $m.Groups[1].Value) { throw 'Téléchargement de Node corrompu. Relance l''installation.' }
    [IO.Compression.ZipFile]::ExtractToDirectory("$tmp/node.zip", "$tmp/x")
    if (Test-Path $nodeDir) { Remove-Item $nodeDir -Recurse -Force }
    Move-Item "$tmp/x/$($m.Groups[2].Value)" $nodeDir
    Remove-Item $tmp -Recurse -Force
  }

  Write-Host "2/$steps Fichiers du bot"
  # La nouvelle version se prépare à côté de l'ancienne, qui reste utilisable tant que la nouvelle n'a pas prouvé qu'elle démarre.
  $name = 'bot-' + (Get-Date -Format 'yyyyMMdd-HHmmss'); $new = Join-Path $app $name
  try { [IO.Compression.ZipFile]::ExtractToDirectory($zip, $new) }
  catch { throw "Impossible de copier le bot : $($_.Exception.GetBaseException().Message)`nVérifie qu'il reste de la place sur le disque. Sinon, télécharge de nouveau le zip et relance." }
  Set-Location $new
  $env:PATH = $nodeDir + [IO.Path]::PathSeparator + $env:PATH
  & $node "$nodeDir/node_modules/npm/bin/npm-cli.js" ci --omit=dev --ignore-scripts --no-audit --no-fund --silent
  if ($LASTEXITCODE -ne 0) { throw 'Le téléchargement des dépendances a échoué. Vérifie ta connexion et relance.' }

  Write-Host "3/$steps Essai du bot"
  Set-Location $app
  # Un antivirus peut retirer un fichier juste après la copie : on recompte avant de dire que c'est installé.
  $list = [IO.Compression.ZipFile]::OpenRead($zip)
  try { $lost = @($list.Entries | Where-Object { $_.Name -and -not (Test-Path -LiteralPath (Join-Path $new $_.FullName)) } | ForEach-Object { $_.FullName }) } finally { $list.Dispose() }
  if ($lost) { throw "$($lost.Count) fichier(s) du bot ont disparu juste après la copie : $($lost[0]). C'est souvent l'antivirus.`nRien n'a été remplacé. Envoie une photo de cette fenêtre à Claude." }
  foreach ($program in $programs) {
    & $node "$name/src/$program" --verifier
    if ($LASTEXITCODE -ne 0) { throw "La nouvelle version ne démarre pas, elle n'a donc rien remplacé. Envoie une photo de cette fenêtre à Claude." }
  }
  Assert-Stopped # l'ancienne version a pu être lancée entre-temps : on n'efface pas ses fichiers pendant qu'elle tourne
  Write-Text "$app/version.txt" $name
  Copy-Item -LiteralPath "$PSScriptRoot/start.ps1", "$PSScriptRoot/run.bat" $app -Force
  if (-not $Trading) {
    Copy-Item "$new/config.example.json" $app -Force
    if (-not (Test-Path "$app/config.json")) { Copy-Item "$src/config.json" "$app/config.json" }
    if (Test-Path "$src/wallets-a-retirer.json") { Copy-Item "$src/wallets-a-retirer.json" "$app/wallets-a-retirer.json" -Force }
  }
  # Les anciennes versions ne servent plus. Un fichier tenu par un autre programme partira à la prochaine mise à jour.
  $old = @(Get-ChildItem $app -Directory -Filter 'bot-*' | Where-Object { $_.Name -ne $name } | ForEach-Object { $_.FullName }) + @('src', 'node_modules', 'package.json', 'package-lock.json' | ForEach-Object { Join-Path $app $_ })
  foreach ($x in $old) { if (Test-Path -LiteralPath $x) { try { Remove-Item -LiteralPath $x -Recurse -Force -ErrorAction SilentlyContinue } catch { } } }

  if ($Trading) {
    try {
      $shell = New-Object -ComObject WScript.Shell
      $l = $shell.CreateShortcut((Join-Path ([Environment]::GetFolderPath('Desktop')) 'Bot de trading (demo).lnk'))
      $l.TargetPath = Join-Path $app 'run.bat'; $l.Arguments = 'trading'; $l.WorkingDirectory = $app; $l.Save()
      Write-Host "`nInstallé. Double-clique sur 'Bot de trading (demo)' sur ton bureau." -ForegroundColor Green
    } catch {
      Write-Host "`nInstallé, mais sans raccourci. Pour démarrer : $app\run.bat trading" -ForegroundColor Yellow
    }
    exit 0
  }

  Write-Host "4/$steps Clés (elles restent sur ton ordinateur)"
  if (-not (Test-Path $envFile)) {
    $rpc = Ask-Rpc
    $claude = Ask 'Clé Claude pour noter les narratives (Entrée pour passer)'
    Write-Text $envFile "SOLANA_RPC_URL=`"$rpc`"`nANTHROPIC_API_KEY=`"$claude`"`nJUPITER_API_KEY=`"`"`nTELEGRAM_BOT_TOKEN=`"`"`nTELEGRAM_CHAT_ID=`"`"`n"
  } else { Write-Host '    Clés déjà enregistrées, je les garde.' }

  Write-Host "5/$steps Test des services"
  while ($true) {
    & $node "$name/src/check.ts"
    if ($LASTEXITCODE -eq 0) { break }
    Write-Host "`nUn service ne répond pas (ligne ÉCHEC). Souvent, il est juste surchargé." -ForegroundColor Yellow
    if ((Ask 'Appuie sur Entrée pour réessayer, ou tape CHANGER pour coller une autre adresse RPC') -ne 'CHANGER') { continue }
    $rpc = Ask-Rpc
    $lines = [IO.File]::ReadAllLines($envFile) | ForEach-Object { if ($_ -like 'SOLANA_RPC_URL=*') { "SOLANA_RPC_URL=`"$rpc`"" } else { $_ } }
    Write-Text $envFile (($lines -join "`n") + "`n")
  }

  try {
    $folder = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Bot memecoin'
    $later = Join-Path $folder 'Plus tard - argent reel'
    New-Item -ItemType Directory -Force $folder, $later | Out-Null
    $shell = New-Object -ComObject WScript.Shell
    foreach ($s in @(@('1 Demarrer le bot', 'start'), @('2 Resultats', 'report'), @('3 Tout vendre et pause', 'panic'), @('4 Reprendre les achats', 'resume'), @('5 Tester les services', 'check'),
        @('Plus tard - argent reel\1 Activer le mode reel', 'setup-real'), @('Plus tard - argent reel\2 Demarrer en ARGENT REEL', 'start-real'), @('Plus tard - argent reel\3 Reprendre les achats reels', 'resume-real'))) {
      $l = $shell.CreateShortcut((Join-Path $folder "$($s[0]).lnk"))
      $l.TargetPath = Join-Path $app 'run.bat'; $l.Arguments = $s[1]; $l.WorkingDirectory = $app; $l.Save()
    }
    if (Test-Path "$src/TUTORIEL-MODE-REEL.html") { Copy-Item "$src/TUTORIEL-MODE-REEL.html" $later -Force }
    Write-Host "`nInstallé. Ouvre le dossier 'Bot memecoin' sur ton bureau, puis '1 Demarrer le bot'." -ForegroundColor Green
  } catch {
    Write-Host "`nInstallé, mais sans raccourcis. Pour démarrer : $app\run.bat" -ForegroundColor Yellow
  }
} catch {
  Write-Host "`nERREUR : $($_.Exception.Message)" -ForegroundColor Red
  exit 1
}
