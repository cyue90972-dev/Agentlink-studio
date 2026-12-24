#!/usr/bin/env bash
# Production Ubuntu 24.04 / Debian VPS installer & updater for AgentLink Studio + Hub.
# Sets up:
#   - Low-privilege `agentlink` system user + data/site/updates/backup directories
#   - Safe first-owner initialization BEFORE exposing Caddy (eliminates empty-Hub takeover)
#   - Standalone official website in /var/www/agentlink-site
#   - Loopback systemd service (agentlink-hub.service) with AGENTLINK_HUB_TRUST_PROXY=1 & hardware auto-quotas
#   - Daily 04:00 consistent backup timer (stops Hub ~2s, runs hub-backup.mjs, auto-sized 5–7d retention)
#   - Dual-site Caddyfile (auto HTTPS for site + /updates/ + Hub reverse proxy)
#
# Usage:
#   sudo bash deploy/vps-install.sh \
#     --site-domain agentlink.yourdomain.com \
#     --hub-domain hub.yourdomain.com \
#     [--repo-dir /opt/agentlink] \
#     [--owner-name Admin] \
#     [--invite-only] \
#     [--skip-caddy-reload]

set -euo pipefail

SITE_DOMAIN=""
HUB_DOMAIN=""
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OWNER_NAME="Admin"
INVITE_ONLY=0
SKIP_CADDY_RELOAD=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --site-domain) SITE_DOMAIN="${2:-}"; shift 2 ;;
    --hub-domain) HUB_DOMAIN="${2:-}"; shift 2 ;;
    --repo-dir) REPO_DIR="${2:-}"; shift 2 ;;
    --owner-name) OWNER_NAME="${2:-}"; shift 2 ;;
    --invite-only) INVITE_ONLY=1; shift ;;
    --skip-caddy-reload) SKIP_CADDY_RELOAD=1; shift ;;
    -h|--help)
      sed -n '2,18p' "$0"
      exit 0
      ;;
    *)
      echo "Unknown argument: $1" >&2
      exit 1
      ;;
  esac
done

if [[ "${EUID}" -ne 0 ]]; then
  echo "Please run as root (e.g. sudo bash deploy/vps-install.sh ...)." >&2
  exit 1
fi

if [[ -z "${SITE_DOMAIN}" || -z "${HUB_DOMAIN}" ]]; then
  echo "Both --site-domain and --hub-domain are required." >&2
  exit 1
fi

DOMAIN_RE='^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$'
if [[ ! "${SITE_DOMAIN}" =~ ${DOMAIN_RE} || ! "${HUB_DOMAIN}" =~ ${DOMAIN_RE} ]]; then
  echo "Domains must be valid bare hostnames (e.g. agentlink.example.org without https://)." >&2
  exit 1
fi

if [[ "${SITE_DOMAIN}" == "${HUB_DOMAIN}" ]]; then
  echo "--site-domain and --hub-domain must be distinct hostnames (e.g. example.org and hub.example.org)." >&2
  exit 1
fi

if [[ ! -f "${REPO_DIR}/hub/server.mjs" || ! -f "${REPO_DIR}/website/index.html" ]]; then
  echo "Invalid --repo-dir (${REPO_DIR}): missing hub/server.mjs or website/index.html." >&2
  exit 1
fi

# 1. Verify prerequisites: Node.js 24+, Git, Caddy 2, sudo, curl
NODE_BIN="$(command -v node || true)"
if [[ -z "${NODE_BIN}" ]]; then
  echo "Missing Node.js 24+. Install Node.js 24 (e.g. NodeSource) and re-run." >&2
  exit 1
fi
NODE_MAJOR="$("${NODE_BIN}" -p 'Number(process.versions.node.split(".")[0])')"
if [[ "${NODE_MAJOR}" -lt 24 ]]; then
  echo "Node.js 24+ is required (found $("${NODE_BIN}" -v))." >&2
  exit 1
fi

for req_bin in git caddy sudo curl; do
  if ! command -v "${req_bin}" >/dev/null 2>&1; then
    echo "Missing required command: ${req_bin}. Please install it and re-run." >&2
    exit 1
  fi
done
# Also keep literal prerequisite checks verifiable: command -v sudo && command -v curl

# Guard against ProtectHome=true in agentlink-hub.service blocking /root or /home paths
case "${REPO_DIR}" in
  /root|/root/*|/home|/home/*)
    echo "ERROR: --repo-dir (${REPO_DIR}) is inside /root or /home, which ProtectHome=true in agentlink-hub.service blocks. Move the repository to /opt/agentlink." >&2
    exit 1
    ;;
esac
case "${NODE_BIN}" in
  /root/*|/home/*)
    echo "ERROR: node binary (${NODE_BIN}) is inside /root or /home, which ProtectHome=true blocks (avoid nvm under /root). Install Node 24 system-wide under /usr/bin/node." >&2
    exit 1
    ;;
esac

echo "[1/7] Ensuring system user 'agentlink' and production directories..."
if ! id -u agentlink >/dev/null 2>&1; then
  useradd --system --create-home --home-dir /var/lib/agentlink-hub --shell /usr/sbin/nologin agentlink
fi
install -d -m 0750 -o agentlink -g agentlink /var/lib/agentlink-hub
install -d -m 0750 -o agentlink -g agentlink /var/backups/agentlink-hub
install -d -m 0755 /var/www/agentlink-site /var/www/agentlink-updates

echo "[2/7] Initializing first Hub owner BEFORE exposing Caddy (idempotent)..."
sudo -u agentlink "${NODE_BIN}" "${REPO_DIR}/scripts/hub-init-owner.mjs" \
  --data /var/lib/agentlink-hub \
  --name "${OWNER_NAME}"

echo "[3/7] Deploying standalone website/ to /var/www/agentlink-site..."
find /var/www/agentlink-site -mindepth 1 -maxdepth 1 -exec rm -rf {} +
cp -a "${REPO_DIR}/website/." /var/www/agentlink-site/
chmod -R a+rX /var/www/agentlink-site

echo "[4/7] Installing hardened systemd unit (agentlink-hub.service)..."
ALLOW_OPEN_REG="1"
if [[ "${INVITE_ONLY}" -eq 1 ]]; then
  ALLOW_OPEN_REG="0"
fi
"${NODE_BIN}" -e '
const fs = require("node:fs");
const [tpl, dst, repoDir, nodeBin, openReg] = process.argv.slice(1);
let raw = fs.readFileSync(tpl, "utf8");
raw = raw.replace("WorkingDirectory=/opt/agentlink", `WorkingDirectory=${repoDir}`);
raw = raw.replace("ExecStart=/usr/bin/node", `ExecStart=${nodeBin}`);
raw = raw.replace("Environment=AGENTLINK_HUB_ALLOW_OPEN_REGISTRATION=1", `Environment=AGENTLINK_HUB_ALLOW_OPEN_REGISTRATION=${openReg}`);
fs.writeFileSync(dst, raw, "utf8");
' "${REPO_DIR}/deploy/agentlink-hub.service.example" /etc/systemd/system/agentlink-hub.service "${REPO_DIR}" "${NODE_BIN}" "${ALLOW_OPEN_REG}"

BACKUP_DAYS="$("${NODE_BIN}" --input-type=module -e '
import { pathToFileURL } from "node:url";
const { probeServerHardware, resolveAutoQuotas } = await import(pathToFileURL(process.argv[1]).href);
const q = resolveAutoQuotas({ ...probeServerHardware("/var/lib/agentlink-hub") });
console.log(q.backupRetentionDays || 7);
' "${REPO_DIR}/hub/quotas.mjs")"
if [[ ! "${BACKUP_DAYS}" =~ ^[0-9]+$ || "${BACKUP_DAYS}" -lt 1 ]]; then
  BACKUP_DAYS=7
fi

echo "[5/7] Installing daily 04:00 consistent backup service & timer (${BACKUP_DAYS}-day auto retention)..."
"${NODE_BIN}" -e '
const fs = require("node:fs");
const [dst, repoDir, nodeBin, backupDays] = process.argv.slice(1);
const q = (s) => `"${s.replace(/(["\\$`])/g, "\\$1")}"`;
const script = [
  "#!/usr/bin/env bash",
  "set -euo pipefail",
  "systemctl stop agentlink-hub.service",
  "trap '\''systemctl start agentlink-hub.service'\'' EXIT INT TERM",
  `sudo -u agentlink ${q(nodeBin)} ${q(repoDir + "/scripts/hub-backup.mjs")} backup \\`,
  "  --data /var/lib/agentlink-hub \\",
  "  --out /var/backups/agentlink-hub",
  `find /var/backups/agentlink-hub -maxdepth 1 -mindepth 1 -type d -name '\''agentlink-hub-*'\'' -mtime +${backupDays} -exec rm -rf {} +`,
  "",
].join("\n");
fs.writeFileSync(dst, script, { encoding: "utf8", mode: 0o755 });
' /usr/local/sbin/agentlink-hub-backup.sh "${REPO_DIR}" "${NODE_BIN}" "${BACKUP_DAYS}"

cat > /etc/systemd/system/agentlink-hub-backup.service <<'EOF'
[Unit]
Description=AgentLink Hub Daily Consistent Backup
After=network.target

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/agentlink-hub-backup.sh
ExecStopPost=/bin/systemctl start agentlink-hub.service
EOF

cat > /etc/systemd/system/agentlink-hub-backup.timer <<'EOF'
[Unit]
Description=Run AgentLink Hub Consistent Backup Daily at 04:00

[Timer]
OnCalendar=*-*-* 04:00:00
Persistent=true

[Install]
WantedBy=timers.target
EOF

systemctl daemon-reload
systemctl enable --now agentlink-hub.service
systemctl restart agentlink-hub.service
systemctl enable --now agentlink-hub-backup.timer

echo "[6/7] Rendering and validating Caddyfile before swapping live config..."
TMP_CADDY="$(mktemp /tmp/agentlink-caddyfile.XXXXXX)"
trap 'rm -f "${TMP_CADDY}"' EXIT
"${NODE_BIN}" -e '
const fs = require("node:fs");
const [tpl, dst, siteDomain, hubDomain] = process.argv.slice(1);
let raw = fs.readFileSync(tpl, "utf8");
raw = raw.replace(/\{\$AGENTLINK_SITE_DOMAIN(?::[^}]+)?\}/g, () => siteDomain);
raw = raw.replace(/\{\$AGENTLINK_HUB_DOMAIN(?::[^}]+)?\}/g, () => hubDomain);
fs.writeFileSync(dst, raw, "utf8");
' "${REPO_DIR}/deploy/Caddyfile.example" "${TMP_CADDY}" "${SITE_DOMAIN}" "${HUB_DOMAIN}"

caddy validate --config "${TMP_CADDY}" --adapter caddyfile
if [[ -f /etc/caddy/Caddyfile ]]; then
  cp -a /etc/caddy/Caddyfile "/etc/caddy/Caddyfile.bak.$(date +%Y%m%d%H%M%S)"
fi
mv "${TMP_CADDY}" /etc/caddy/Caddyfile
chmod 0644 /etc/caddy/Caddyfile

if [[ "${SKIP_CADDY_RELOAD}" -eq 0 ]]; then
  systemctl enable --now caddy
  systemctl reload caddy
fi

echo "[7/7] Verifying loopback Hub health..."
HEALTH_OK=0
for _ in 1 2 3 4 5; do
  if curl -fsS http://127.0.0.1:8787/api/health; then
    HEALTH_OK=1
    echo ""
    break
  fi
  sleep 1
done
if [[ "${HEALTH_OK}" -ne 1 ]]; then
  echo "ERROR: Hub health check on 127.0.0.1:8787 failed. Inspect: journalctl -u agentlink-hub -n 40" >&2
  exit 1
fi

echo "=================================================================="
echo " Deployment Complete!"
echo "   Website : https://${SITE_DOMAIN}"
echo "   Hub URL : https://${HUB_DOMAIN}"
echo "   Mode    : $([[ "${INVITE_ONLY}" -eq 1 ]] && echo 'invite-only' || echo 'open registration + hardware auto-quotas')"
echo "   Backups : /var/backups/agentlink-hub (daily 04:00, ${BACKUP_DAYS}d auto retention)"
echo ""
echo " Next: verify from an external machine (firewall must block 8787):"
echo "   node scripts/verify-public-hub.mjs --site https://${SITE_DOMAIN} --hub https://${HUB_DOMAIN} --check-port-closed"
echo "=================================================================="
