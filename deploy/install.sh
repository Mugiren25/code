#!/usr/bin/env bash
# Installe ou met à jour le bot sur un serveur Ubuntu/Debian : sudo bash deploy/install.sh
# Garde .env, config.json et data/ s'ils existent déjà.
set -euo pipefail

APP=/opt/memecoin-bot
NODE=/opt/memecoin-bot-node
BOT_USER=memebot
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

die() { echo "ERREUR : $*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || die "lance ce script avec sudo."
command -v systemctl >/dev/null || die "ce serveur n'a pas systemd. Prends Ubuntu 22.04 ou plus récent."
[ "$SRC" != "$APP" ] || die "lance le script depuis le dossier dézippé, pas depuis $APP."
[ -f "$APP/config.json" ] || [ -f "$SRC/config.json" ] || die "config.json est absent (il est dans le zip, pas sur GitHub)."
case "$(uname -m)" in x86_64) ARCH=x64 ;; aarch64) ARCH=arm64 ;; *) die "processeur non pris en charge : $(uname -m)" ;; esac

echo "1/5 Outils"
if ! command -v curl >/dev/null || ! command -v xz >/dev/null; then
  apt-get update -qq && apt-get install -y -qq curl ca-certificates xz-utils >/dev/null
fi

echo "2/5 Node.js 22 (site officiel, somme de contrôle vérifiée)"
if [ ! -x "$NODE/bin/node" ]; then
  TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
  BASE=https://nodejs.org/dist/latest-v22.x
  curl -fsSL "$BASE/SHASUMS256.txt" -o "$TMP/sums"
  FILE="$(grep -o "node-v22[0-9.]*-linux-$ARCH.tar.xz" "$TMP/sums" | head -1)"
  [ -n "$FILE" ] || die "version de Node introuvable."
  curl -fsSL "$BASE/$FILE" -o "$TMP/$FILE"
  (cd "$TMP" && grep " $FILE\$" sums | sha256sum -c --quiet) || die "téléchargement de Node corrompu."
  mkdir -p "$NODE" && tar -xJf "$TMP/$FILE" -C "$NODE" --strip-components=1 --no-same-owner
fi
export PATH="$NODE/bin:$PATH"

echo "3/5 Fichiers du bot"
id "$BOT_USER" >/dev/null 2>&1 || useradd --system --home-dir "$APP" --shell /usr/sbin/nologin "$BOT_USER"
systemctl stop memecoin-bot 2>/dev/null || true
mkdir -p "$APP/data"
rm -rf "$APP/src"
cp -r "$SRC/src" "$SRC/package.json" "$SRC/package-lock.json" "$SRC/config.example.json" "$APP/"
[ -f "$APP/config.json" ] || cp "$SRC/config.json" "$APP/config.json"
(cd "$APP" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund --silent)

echo "4/5 Clés (rien ne s'affiche quand tu colles, c'est normal)"
if [ ! -f "$APP/.env" ]; then
  ask() { local v; read -rsp "$1 : " v </dev/tty; echo >/dev/tty; printf '%s' "$v" | tr -d '[:space:]"'; }
  RPC="${SOLANA_RPC_URL:-$(ask 'Adresse RPC Solana (https://...)')}"
  [[ "$RPC" == https://* ]] || die "l'adresse RPC doit commencer par https://"
  if [ -z "${SOLANA_RPC_URL:-}" ]; then
    ANTHROPIC_API_KEY="$(ask 'Clé Claude (Entrée pour passer)')"
    TELEGRAM_BOT_TOKEN="$(ask 'Token du bot Telegram (Entrée pour passer)')"
    TELEGRAM_CHAT_ID=""
    [ -z "$TELEGRAM_BOT_TOKEN" ] || TELEGRAM_CHAT_ID="$(ask 'Identifiant de ton chat Telegram')"
  fi
  (umask 077; cat > "$APP/.env" <<EOF
SOLANA_RPC_URL="$RPC"
ANTHROPIC_API_KEY="${ANTHROPIC_API_KEY:-}"
JUPITER_API_KEY=""
TELEGRAM_BOT_TOKEN="${TELEGRAM_BOT_TOKEN:-}"
TELEGRAM_CHAT_ID="${TELEGRAM_CHAT_ID:-}"
EOF
  )
else
  echo "    .env existe déjà, je le garde."
fi
# Le bot ne peut écrire que dans data/ et ne peut pas modifier son propre code.
chown -R root:root "$APP"
chown -R "$BOT_USER:$BOT_USER" "$APP/data"
chown "root:$BOT_USER" "$APP/.env" && chmod 640 "$APP/.env"

cat > /etc/systemd/system/memecoin-bot.service <<EOF
[Unit]
Description=Bot memecoin (simulation)
After=network-online.target
Wants=network-online.target

[Service]
User=$BOT_USER
WorkingDirectory=$APP
ExecStart=$NODE/bin/node src/index.ts
Restart=always
RestartSec=10
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths=$APP/data

[Install]
WantedBy=multi-user.target
EOF

cat > /usr/local/bin/memebot <<EOF
#!/usr/bin/env bash
[ "\$(id -u)" = 0 ] || exec sudo "\$0" "\$@"
cd $APP || exit 1
run() { runuser -u $BOT_USER -- $NODE/bin/node "\$@"; }
case "\${1:-}" in
  start|stop|restart) systemctl "\$1" memecoin-bot ;;
  status) systemctl status memecoin-bot --no-pager ;;
  logs) journalctl -u memecoin-bot -n 50 -f ;;
  report) run src/report.ts ;;
  check) run src/check.ts ;;
  panic) runuser -u $BOT_USER -- touch data/STOP && echo "Demande envoyée : vente de tout et pause. Suis avec : memebot logs" ;;
  resume) systemctl stop memecoin-bot && sed -i 's/"paused": true/"paused": false/' data/state.json && chown $BOT_USER:$BOT_USER data/state.json && systemctl start memecoin-bot && echo "Achats réactivés." ;;
  *) echo "Usage : memebot start|stop|restart|status|logs|report|check|panic|resume" ; exit 1 ;;
esac
EOF
chmod 755 /usr/local/bin/memebot
systemctl daemon-reload

echo "5/5 Test des services"
if ! memebot check; then
  echo
  echo "Un service ne répond pas, donc je n'ai pas démarré le bot."
  echo "Adresse RPC à changer : sudo nano $APP/.env   puis : memebot check   puis : sudo systemctl enable --now memecoin-bot"
  exit 1
fi
systemctl enable --now memecoin-bot
echo
echo "Le bot tourne, en SIMULATION. Commandes : memebot logs, memebot report, memebot panic, memebot resume"
