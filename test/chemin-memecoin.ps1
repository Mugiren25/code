# TEMPORAIRE : le chemin exact de la personne. Vraie version d'avant installée et lancée, ses deux pannes reproduites, puis le nouveau zip par-dessus.
if (-not $env:GITHUB_ACTIONS) { throw 'Réservé aux machines jetables de GitHub.' }
# Mêmes outils que l'essai complet, jusqu'à sa première vérification.
$tools = ([IO.File]::ReadAllText("$PSScriptRoot\windows-memecoin.ps1") -split "Check 'zip extrait'")[0].Replace('$PSScriptRoot', "$PSScriptRoot")
. ([scriptblock]::Create($tools))
$old = 'bcf2e6d'; $new = $from; $config = '{"wallets":[{"address":"TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA","label":"essai 1"},{"address":"ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL","label":"essai 2"}]}'
function Start-Old { Start-Process "$desk\1 Demarrer le bot.lnk"; Wait-For 60 { Invoke-RestMethod "$url/state" -TimeoutSec 5 } }
function Close-Bot { [Fenetre]::Fermer('PolarTrade (simulation)') | Out-Null; Wait-For 30 { -not (Get-Bot) } | Out-Null; Start-Sleep 2 }
function Count-Files { @(Get-ChildItem "$app\src" -Recurse -File).Count }
Check 'zips' {
  [IO.File]::WriteAllText("$PWD\config.json", $config); node deploy/zip.ts --memecoin "$tmp\neuf.zip"; New-Item -ItemType Directory $new, "$tmp\ancien" | Out-Null; Expand-Archive "$tmp\neuf.zip" $new
  git -c core.autocrlf=false archive --format=zip -o "$tmp\ancien.zip" $old INSTALLER-WINDOWS.bat TUTORIEL-MODE-REEL.html package.json package-lock.json config.example.json src deploy/windows; if ($LASTEXITCODE) { throw 'ancienne version introuvable' }
  Expand-Archive "$tmp\ancien.zip" "$tmp\ancien"; [IO.File]::WriteAllText("$tmp\ancien\config.json", $config)
}
$from = "$tmp\ancien"
Check 'version d''avant installée et lancée' { $o = Install "https://rpc.invalid/?api-key=faux`r`n`r`n"; if ($o -notmatch 'Ouvre le dossier') { throw $o }; $s = Start-Old; Start-Sleep 3; Close-Bot; "$($s.equity) SOL fictifs, $(Count-Files) fichiers" }
Write-Own 'telegram.json' '{"temoin":1}'; Write-Own 'data-live\temoin.json' '{"temoin":2}'; Write-Own 'data\trades.jsonl' "{`"type`":`"close`",`"at`":1,`"pnlSol`":0.5,`"costSol`":1,`"name`":`"ESSAI`"}`n"
Write-Own 'wallets.json' '{"minWallets":1,"wallets":[{"address":"TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA","label":"choisi sur la page"}]}'; $script:own = $true
Check 'PANNE 1 avec la version d''avant : un fichier absent du dossier extrait' {
  Move-Item "$from\src\engine.ts" $tmp; try { $o = Install } finally { Move-Item "$tmp\engine.ts" "$from\src" }
  $p = Start-Process cmd.exe "/s /c `"`"$app\run.bat`" start 2>&1`"" -NoNewWindow -PassThru -RedirectStandardInput "$tmp\clavier.txt" -RedirectStandardOutput "$tmp\photo.txt"; if (-not $p.WaitForExit(60000)) { throw 'le bot tourne' }
  $e = [IO.File]::ReadAllText("$tmp\photo.txt"); if ($o -notmatch 'Installé\. Ouvre' -or $e -notmatch 'ERR_MODULE_NOT_FOUND') { throw "pas reproduite : $o /// $e" }; "reproduite : « Installé », puis $(($e -split "`n" | Where-Object { $_ -match '^Error' }) -join '')"
}
Check 'remise en état' { $o = Install; if ($o -notmatch 'Ouvre le dossier') { throw $o }; "$(Count-Files) fichiers" }
Check 'PANNE 2 avec la version d''avant : un ancien fichier tenu par un autre programme' {
  $n = Count-Files; $h = [IO.File]::Open("$app\src\engine.ts", 'Open', 'Read', 'Read'); try { $o = Install } finally { $h.Close() }
  if ($o -match 'Installé' -or $o -notmatch 'ERREUR' -or (Count-Files) -ge $n) { throw "pas reproduite : $o, $(Count-Files) fichiers" }; "reproduite : $n fichiers avant, $(Count-Files) après, $(($o -split "`n" | Where-Object { $_ -match 'ERREUR' }) -join '')"
}
$from = $new
Check 'nouveau zip par-dessus la version abîmée' { $o = Install; if ($o -notmatch 'Ouvre le dossier') { throw $o }; Assert-Works; (Get-ChildItem $app | ForEach-Object { $_.Name }) -join ' ' }
Check 'bot lancé par le raccourci, tout est gardé' { $s = Start-Bot; if ($s.walletList[0].label -ne 'choisi sur la page' -or $s.closed -ne 1) { throw "$($s.walletList[0].label), $($s.closed) trade" }; Close-Bot; "$($s.closed) trade, $($s.equity) SOL fictifs" }
Check 'activation du réel : la fenêtre garde la saisie cachée' {
  # Le garde-fou arrête le programme avant le bot. On regarde seulement si Node voit bien un clavier et un écran, nécessaires pour cacher la clé.
  $env:NODE_OPTIONS = "--import=data:text/javascript,import{appendFileSync}from'node:fs';appendFileSync(process.env.ESSAI_ECRAN,process.stdin.isTTY+'/'+process.stdout.isTTY+'\n') $env:NODE_OPTIONS"; $env:ESSAI_ECRAN = "$tmp\ecran.txt"
  Start-Process "$desk\Plus tard - argent reel\1 Activer le mode reel.lnk"; $l = Wait-For 30 { $x = @([IO.File]::ReadAllLines("$tmp\ecran.txt")); if ($x.Count -ge 2) { , $x } }
  if ($l[-1] -ne 'true/true') { throw "$l" }; "$l"
}
Write-Host "::notice title=Chemin réel du bot memecoin::$(($report | ForEach-Object { $_ -replace '%', '%25' -replace "`r", '' -replace "`n", ' / ' }) -join '%0A')"
exit $script:bad
