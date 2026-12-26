# TEMPORAIRE : le chemin exact de l'utilisateur, avec les vrais anciens zips : première version, mise à jour abîmée, puis nouveau zip.
if (-not $env:GITHUB_ACTIONS) { throw 'Réservé aux machines jetables de GitHub.' }
$one = '2082f36'; $two = 'ae15420'; $tmp = $env:RUNNER_TEMP
git fetch -q --unshallow origin; foreach ($v in $one, $two) { git -c core.autocrlf=false archive --format=zip -o "$tmp\$v.zip" $v INSTALLER-BOT-TRADING.bat package.json package-lock.json src deploy/windows; Expand-Archive "$tmp\$v.zip" "$tmp\$v" }
node deploy/zip.ts "$tmp\neuf.zip"; Expand-Archive "$tmp\neuf.zip" "$tmp\neuf"
# Mêmes outils que l'essai complet
. ([scriptblock]::Create(([IO.File]::ReadAllText("$PWD\test\windows.ps1") -split 'New-Item -ItemType Directory -Force "\$meme')[0]))
function Wait-Ready { Wait-For 200 { $x = Get-State; if ($x.ready) { $x } } }
$script:was = $null
Check 'première version installée et lancée' { $script:from = "$tmp\$one"; $o = As-Explorer { Install }; if ($o -notmatch 'Double-clique') { throw $o }; Start-Bot; $s = Wait-Ready; Start-Sleep 5; $script:was = @{ since = $s.since; equity = $s.equity; models = $s.models.Count; code = [IO.File]::ReadAllText("$data\code.txt") }; "compte $($s.equity), $($s.models.Count) réglages" }
Check 'fermeture' { Close-Window; Wait-For 30 { -not (Get-Bot) } | Out-Null; Start-Sleep 3 }
Check 'mise à jour abîmée : même erreur que sur la photo' {
  $script:from = "$tmp\$two"; Remove-Item "$from\src\trading\analysis.ts"; $o = As-Explorer { Install }; if ($o -notmatch 'Double-clique') { throw $o }
  $p = Start-Process cmd.exe "/s /c `"`"$app\run.bat`" trading 2>&1`"" -NoNewWindow -PassThru -RedirectStandardInput "$tmp\vide.txt" -RedirectStandardOutput "$tmp\photo.txt"; $o = Read-End $p 'photo'
  if ($o -notmatch "Cannot find module '.*analysis\.ts' imported from .*bot\.ts") { throw $o }; $Matches[0]
}
Check 'nouveau zip installé par-dessus' { $script:from = "$tmp\neuf"; $o = As-Explorer { Install }; if ($o -notmatch 'Double-clique') { throw $o }; (Get-ChildItem $app).Name -join ' ' }
Check 'bot lancé par le raccourci, tout est gardé' {
  Start-Bot; $s = Wait-Ready; $l = Get-State 'lent/state'
  $now = @{ since = $s.since; equity = $s.equity; models = $s.models.Count; code = [IO.File]::ReadAllText("$data\code.txt") }
  foreach ($k in 'since', 'equity', 'models', 'code') { if ($now[$k] -ne $was[$k]) { throw "$k a changé" } }
  "compte $($s.equity), lent $($l.equity), $($s.models.Count) réglages, même code"
}
Write-Host "::notice title=Chemin::$(($report | ForEach-Object { $_ -replace '%', '%25' -replace "`r", '' -replace "`n", ' / ' }) -join '%0A')"
exit $script:bad
