# Linux Server Deployment Guide

## Prerequisites on Linux Laptop
- Ubuntu 22.04+ / Debian 12+ / any modern Linux
- Node.js 20+ (LTS recommended)
- Git

```bash
# Install Node.js 20 LTS
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt-get install -y nodejs git

# Verify
node --version  # Should show v20.x.x
npm --version
```

## ⚡ One-Click Setup (recommended)

Everything below in one script: installs Node 20 + user-level PM2, creates
the data dir, generates a `.env` with a fresh JWT secret, runs `npm ci`,
starts the API under PM2 and registers it for boot:

```bash
cd ~/avocado-stock-manager/avocado-stock-server   # (or wherever you cloned)
bash setup-linux.sh
```

It ends with your API URL — enter that in the Windows app
(First-Run Wizard → manual entry → `http://<that-ip>:3001`).

Manual steps, if you prefer:

## 1. Clone & Setup Server

```bash
# Clone your repo
cd ~
git clone https://github.com/skastudiodev/avocado-stock-manager.git
cd avocado-stock-manager/avocado-stock-server

# Install dependencies (compiles better-sqlite3 natively on Linux)
npm ci

# Create production config
cp .env.example .env
# Edit .env with your values (see below)
nano .env
```

## 2. Configure `.env`

```env
# Server
PORT=3001
HOST=0.0.0.0

# Database (persistent location)
DB_PATH=/home/$USER/avocado-data/avocado-stock.db

# Auth - GENERATE A STRONG SECRET!
# Run: openssl rand -base64 32
JWT_SECRET=your-64-char-base64-secret-here

# Token expiry
JWT_EXPIRES_IN=24h

# CORS - restrict to your client IPs in production
# For Tailscale/VPN: use the Tailscale IPs
# For public access with Cloudflare: use your domain
CORS_ORIGIN=https://your-domain.com,http://100.x.x.x:5173

# Environment
NODE_ENV=production

# Backup
BACKUP_DIR=/home/$USER/avocado-data/backups
BACKUP_RETENTION_DAYS=30
```

**Generate JWT_SECRET:**
```bash
openssl rand -base64 32
# Copy output to .env JWT_SECRET
```

## 3. Initialize Database & Build

```bash
# Create data directory
mkdir -p /home/$USER/avocado-data/backups

# Build TypeScript
npm run build

# Test start
npm start
# Should show: [API] Server listening on http://0.0.0.0:3001
# Press Ctrl+C to stop
```

## 4. Run 24/7 with systemd (Recommended)

```bash
# Create systemd service
sudo tee /etc/systemd/system/avocado-stock-api.service > /dev/null <<EOF
[Unit]
Description=Avocado Stock Manager API
After=network.target

[Service]
Type=simple
User=$USER
WorkingDirectory=/home/$USER/avocado-stock-manager/avocado-stock-server
ExecStart=/usr/bin/node dist/main.js
Restart=on-failure
RestartSec=10
Environment=NODE_ENV=production
EnvironmentFile=/home/$USER/avocado-stock-manager/avocado-stock-server/.env

# Logging
StandardOutput=journal
StandardError=journal
SyslogIdentifier=avocado-stock-api

# Security
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=read
ReadWritePaths=/home/$USER/avocado-data

[Install]
WantedBy=multi-user.target
EOF

# Reload and enable
sudo systemctl daemon-reload
sudo systemctl enable avocado-stock-api
sudo systemctl start avocado-stock-api

# Check status
sudo systemctl status avocado-stock-api

# View logs
sudo journalctl -u avocado-stock-api -f
```

## 5. Remote Access - "Static IP from Anywhere"

### Option A: Tailscale (Easiest, Free, Secure) ⭐ RECOMMENDED

```bash
# On Linux server:
curl -fsSL https://tailscale.com/install.sh | sh
sudo tailscale up
# Note the Tailscale IP (100.x.x.x)

# On each Windows client:
# 1. Install Tailscale from https://tailscale.com/download
# 2. Sign in with same account
# 3. In client app, enter server URL: http://100.x.x.x:3001
```

**Benefits:** Works from anywhere (home, office, mobile), no port forwarding, free for personal use.

### Option B: Cloudflare Tunnel (Free, HTTPS, Custom Domain)

```bash
# On Linux server:
curl -fsSL https://pkg.cloudflare.com/cloudflare.gpg | sudo tee /usr/share/keyrings/cloudflare.gpg
echo "deb [signed-by=/usr/share/keyrings/cloudflare.gpg] https://pkg.cloudflare.com/cloudflared/ubuntu $(lsb_release -cs) main" | sudo tee /etc/apt/sources.list.d/cloudflared.list
sudo apt update && sudo apt install cloudflared

# Authenticate
cloudflared tunnel login
# Follow browser link, select your domain

# Create tunnel
cloudflared tunnel create avocado-stock
# Note the tunnel UUID

# Configure
mkdir -p ~/.cloudflared
cat > ~/.cloudflared/config.yml <<EOF
tunnel: <TUNNEL-UUID>
credentials-file: ~/.cloudflared/<TUNNEL-UUID>.json

ingress:
  - hostname: api.yourdomain.com
    service: http://localhost:3001
  - service: http_status:404
EOF

# Run as service
sudo cloudflared service install
sudo systemctl enable cloudflared
sudo systemctl start cloudflared

# In Cloudflare DNS: Add CNAME api -> <TUNNEL-UUID>.cfargotunnel.com
```

**Client URL:** `https://api.yourdomain.com`

### Option C: ngrok (Quick Test, Paid for Persistent)

```bash
# Install
curl -s https://ngrok-agent.s3.amazonaws.com/ngrok.asc | sudo tee /etc/apt/trusted.gpg.d/ngrok.asc
echo "deb https://ngrok-agent.s3.amazonaws.com buster main" | sudo tee /etc/apt/sources.list.d/ngrok.list
sudo apt update && sudo apt install ngrok

# Auth (get token from https://dashboard.ngrok.com/get-started/your-authtoken)
ngrok config add-authtoken <YOUR_TOKEN>

# Run tunnel
ngrok http 3001
# Use the https://xxxxx.ngrok-free.app URL in clients
```

## 6. Migrate Existing Data (If Any)

```bash
# On Windows, copy your database:
# %APPDATA%/abacate-avocado-stock-manager/data/avocado-stock.db

# On Linux:
scp user@windows-pc:/path/to/avocado-stock.db /home/$USER/avocado-data/

# Or if using the same repo, just ensure DB_PATH points to it
```

## 7. Firewall (If Not Using Tailscale/Cloudflare)

```bash
# Allow only your client subnet (adjust to your LAN)
sudo ufw allow from 192.168.1.0/24 to any port 3001
sudo ufw allow from 100.64.0.0/10 to any port 3001  # Tailscale
sudo ufw enable
```

## 8. Verify Everything Works

```bash
# Health check
curl http://localhost:3001/health
# {"status":"ok","timestamp":"..."}

# From Windows client browser:
# http://<server-ip>:3001/health  (or Tailscale IP, or Cloudflare domain)

# Login test
curl -X POST http://localhost:3001/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"username":"admin","password":"admin123"}'
```

## 8b. Run with PM2 (instead of systemd)

The repo ships [ecosystem.config.cjs](ecosystem.config.cjs) which runs the app
directly via `tsx` (no build step required).

```bash
# Install PM2 as YOUR user (NEVER with sudo — see troubleshooting below)
npm install -g pm2

cd ~/Desktop/avocado-stock-manager/avocado-stock-server
mkdir -p logs
pm2 start ecosystem.config.cjs
pm2 save
pm2 startup          # follow the printed instruction to make it start on boot
pm2 status            # should show avocado-stock-api online
pm2 logs avocado-stock-api --lines 50
```

| Issue | Fix |
|-------|-----|
| `pm2 status` only shows processes when using `sudo` | Two separate PM2 daemons exist: a **root** one (from `sudo npm i -g pm2` / `sudo pm2 start`) and your user one. `sudo pm2` always talks to the root daemon. **One-time cleanup:** `sudo pm2 kill && sudo pm2 delete all` (stops & unregisters the root daemon's apps), then re-do `pm2 start ecosystem.config.cjs` **without** `sudo` and `pm2 save`. From then on plain `pm2 status` shows your app. |
| `Script not found: .../dist/main.js` | Stale `ecosystem.config.js` (the old build-based config) — use `ecosystem.config.cjs` only; the `.js` file was removed from the repo. Pull and re-run `pm2 start ecosystem.config.cjs`. |
| Permission errors in `node_modules` when deleting | An earlier `sudo npm install` left root-owned files. Fix: `sudo chown -R $USER:$USER node_modules` |

## 9. Backup Strategy

```bash
# Add daily backup cron
crontab -e
# Add:
0 2 * * * /usr/bin/node /home/$USER/avocado-stock-manager/avocado-stock-server/dist/main.js backup 2>&1 | logger -t avocado-backup
# Or use the API: curl -X POST http://localhost:3001/api/backups -H "Authorization: Bearer <admin-token>" -d '{"tag":"daily-cron"}'

# Off-site backup (rsync to another machine/NAS)
# Add to crontab:
0 3 * * * rsync -avz /home/$USER/avocado-data/backups/ user@backup-server:/path/to/avocado-backups/
```

## Troubleshooting

| Issue | Fix |
|-------|-----|
| "Cannot find module" | Run `npm ci` in server directory |
| "Database locked" | Ensure only one instance running (`systemctl status`) |
| "CORS error" | Check `.env` CORS_ORIGIN matches client URL exactly |
| "JWT expired" | Token expires in 24h - just log in again |
| "Connection refused" | Check firewall, service running, correct IP/port |

## Updating

```bash
cd ~/avocado-stock-manager
git pull
cd avocado-stock-server
npm ci
npm run build
sudo systemctl restart avocado-stock-api