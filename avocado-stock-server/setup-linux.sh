#!/usr/bin/env bash
# ============================================================================
# Abacate Avocado Stock Manager — one-click Linux setup.
#
# Installs Node 20 (if missing), PM2 (user-level, no sudo), creates the
# data dir + .env with a generated JWT secret, installs dependencies,
# starts the API under PM2 and registers it for boot.
#
# Usage:  cd avocado-stock-server && bash setup-linux.sh
# ============================================================================
set -euo pipefail

SERVER_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DATA_DIR="$HOME/avocado-data"
PORT="${PORT:-3001}"

say()  { printf '\n\033[1;32m[setup]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[setup] (warn)\033[0m %s\n' "$*"; }
die()  { printf '\033[1;31m[setup] ERROR:\033[0m %s\n' "$*"; exit 1; }

cd "$SERVER_DIR"

# ---------------------------------------------------------------- Node.js ---
if ! command -v node >/dev/null 2>&1; then
  say "Node.js not found — installing Node 20 via NodeSource (needs sudo)..."
  curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash - || {
    warn "NodeSource install failed — trying apt fallback"; sudo apt-get install -y nodejs npm; }
  command -v node >/dev/null 2>&1 || die "Could not install Node.js. Install it manually and re-run."
fi
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
say "Using Node $(node --version)"
[ "$NODE_MAJOR" -ge 18 ] || die "Node 18+ required (found major $NODE_MAJOR)."

# -------------------------------------------------------------------- npm ---
# Global npm installs must land in a user-writable prefix, otherwise
# `npm i -g pm2` fails with EACCES and drags everything into sudo territory.
NPM_PREFIX="$(npm prefix -g)"
if [ ! -w "$NPM_PREFIX/lib" ]; then
  export PREFIX="$HOME/.npm-global"
  export PATH="$PREFIX/bin:$PATH"
  mkdir -p "$PREFIX"
  say "Global npm prefix not writable — using $PREFIX (no sudo needed)."
  # Persist for future shells
  grep -q '.npm-global' "$HOME/.bashrc" 2>/dev/null || \
    { echo 'export PATH="$HOME/.npm-global/bin:$PATH"' >> "$HOME/.bashrc"; \
      warn "Added ~/.npm-global/bin to PATH in ~/.bashrc (run: source ~/.bashrc)"; }
fi

# ------------------------------------------------------------------- PM2 -----
if ! command -v pm2 >/dev/null 2>&1; then
  say "Installing PM2 (user-level)..."
  npm install -g pm2
fi

# Clean up any stale ROOT pm2 daemon so it can't shadow the user one.
if [ -S "$HOME/.pm2/pm2.sock" ] || pm2 pid >/dev/null 2>&1; then :; fi
if [ -e "/root/.pm2/pm2.sock" ]; then
  warn "Stopping any app in a stale root PM2 daemon..."
  sudo -n pm2 kill 2>/dev/null || true
fi

# ----------------------------------------------------------------- data + env
say "Preparing data dir: $DATA_DIR"
mkdir -p "$DATA_DIR/backups"

if [ -f ".env" ]; then
  warn ".env already exists — leaving it untouched."
else
  say "Creating .env (auto-generated JWT secret)..."
  cat > .env <<EOF
PORT=$PORT
HOST=0.0.0.0
DB_PATH=$DATA_DIR/avocado-stock.db
JWT_SECRET=$(openssl rand -base64 32)
JWT_EXPIRES_IN=24h
CORS_ORIGIN=*
NODE_ENV=production
BACKUP_DIR=$DATA_DIR/backups
BACKUP_RETENTION_DAYS=30
EOF
fi

# ------------------------------------------------------------------- install
say "Installing dependencies (npm ci)..."
npm ci

# -------------------------------------------------------------------- start
say "Starting avocado-stock-api under PM2..."
if pm2 describe avocado-stock-api >/dev/null 2>&1; then
  pm2 delete avocado-stock-api
fi
mkdir -p "$SERVER_DIR/logs"
# Root-owned log leftovers from a previous sudo run block the user daemon.
[ -w "$SERVER_DIR/logs/out.log" ] || rm -f "$SERVER_DIR/logs/out.log" "$SERVER_DIR/logs/err.log" 2>/dev/null || true
pm2 start ecosystem.config.cjs
pm2 save --force

# Boot persistence (best effort; prompt user if the generated line needs sudo)
say "Registering PM2 to start on boot..."
pm2 startup systemd -u "$USER" --hp "$HOME" > /dev/null 2>&1 || \
  warn "pm2 startup needs a sudo line — if it printed one, run it manually."

# ------------------------------------------------------------------- health
say "Waiting for /health..."
for i in $(seq 1 15); do
  if curl -fsS "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then
    say "Server is UP ✅"
    break
  fi
  sleep 1
done
curl -fsS "http://127.0.0.1:$PORT/health" >/dev/null 2>&1 || \
  { warn "Server not responding yet — check: pm2 logs avocado-stock-api --lines 50"; }

# ------------------------------------------------------------------ summary
LIP="$(hostname -I 2>/dev/null | awk '{print $1}')"
[ -n "${LIP:-}" ] || LIP="<server-ip>"
printf '\n'
say "Setup complete 🥑"
cat <<EOF

  API URL for the Windows app:  http://$LIP:$PORT

  Useful commands:
    pm2 status
    pm2 logs avocado-stock-api --lines 50
    pm2 restart avocado-stock-api
    pm2 delete avocado-stock-api   (stop + unregister)

  First login:  admin / admin123   (change it in the app!)
EOF
