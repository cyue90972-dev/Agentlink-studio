#!/usr/bin/env bash
# One-command production VPS updater for AgentLink Studio + Hub + Auto-Updater manifest.
# Eliminates manual git safe.directory errors and manual base64 latest.json copy-pasting.
#
# Usage:
#   sudo bash /opt/agentlink/deploy/vps-update.sh \
#     [--site-domain overlinkstudio.work] \
#     [--hub-domain hub.overlinkstudio.work] \
#     [--repo-dir /opt/agentlink] \
#     [--github-repo cyue90972-dev/Agentlink-studio] \
#     [--skip-latest-json]

set -euo pipefail

SITE_DOMAIN="overlinkstudio.work"
HUB_DOMAIN="hub.overlinkstudio.work"
REPO_DIR="/opt/agentlink"
GITHUB_REPO="cyue90972-dev/Agentlink-studio"
SKIP_LATEST=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --site-domain) SITE_DOMAIN="${2:-}"; shift 2 ;;
    --hub-domain) HUB_DOMAIN="${2:-}"; shift 2 ;;
    --repo-dir) REPO_DIR="${2:-}"; shift 2 ;;
    --github-repo) GITHUB_REPO="${2:-}"; shift 2 ;;
    --skip-latest-json) SKIP_LATEST=1; shift ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; exit 1 ;;
  esac
done

if [[ "${EUID}" -ne 0 ]]; then
  echo "Please run as root (sudo bash $0 ...)." >&2
  exit 1
fi

echo "[1/3] Pulling latest repository code in ${REPO_DIR}..."
git -c safe.directory="${REPO_DIR}" -C "${REPO_DIR}" pull --ff-only origin main

echo "[2/3] Deploying Hub, website, and Caddy configuration..."
bash "${REPO_DIR}/deploy/vps-install.sh" \
  --site-domain "${SITE_DOMAIN}" \
  --hub-domain "${HUB_DOMAIN}" \
  --repo-dir "${REPO_DIR}"

if [[ "${SKIP_LATEST}" -eq 0 ]]; then
  echo "[3/3] Syncing /var/www/agentlink-updates/latest.json from latest GitHub Release..."
  RELEASE_JSON="$(curl -fsSL -H "Accept: application/vnd.github+json" "https://api.github.com/repos/${GITHUB_REPO}/releases/latest")"
  node -e '
    const fs = require("node:fs");
    const rel = JSON.parse(process.argv[1]);
    const tag = String(rel.tag_name || "").trim();
    const version = tag.replace(/^v/i, "");
    const assets = Array.isArray(rel.assets) ? rel.assets : [];
    const exe = assets.find((a) => /win-x64-tauri-setup\.exe$/i.test(a.name || ""));
    const sig = assets.find((a) => /win-x64-tauri-setup\.exe\.sig$/i.test(a.name || ""));
    if (!version || !exe || !sig) {
      console.error("Latest GitHub Release is missing signed Windows .exe or .sig asset; skipping latest.json update.");
      process.exit(2);
    }
    process.stdout.write(JSON.stringify({ version, exeUrl: exe.browser_download_url, sigUrl: sig.browser_download_url, pubDate: rel.published_at || new Date().toISOString() }));
  ' "${RELEASE_JSON}" > /tmp/agentlink-release-meta.json && {
    SIG_URL="$(node -p 'JSON.parse(require("fs").readFileSync("/tmp/agentlink-release-meta.json","utf8")).sigUrl')"
    SIG_CONTENT="$(curl -fsSL "${SIG_URL}")"
    node -e '
      const fs = require("node:fs");
      const meta = JSON.parse(fs.readFileSync("/tmp/agentlink-release-meta.json", "utf8"));
      const sigB64 = Buffer.from(process.argv[1], "utf8").toString("base64");
      const out = {
        version: meta.version,
        notes: `AgentLink Studio ${meta.version}: Cross-region multi-Agent collaborative workbench with HTTPS Hub & signed auto-updater.`,
        pub_date: meta.pubDate,
        platforms: {
          "windows-x86_64": {
            signature: sigB64,
            url: meta.exeUrl,
          },
        },
      };
      fs.writeFileSync("/var/www/agentlink-updates/latest.json.tmp", JSON.stringify(out, null, 2) + "\n", { mode: 0o644 });
      fs.renameSync("/var/www/agentlink-updates/latest.json.tmp", "/var/www/agentlink-updates/latest.json");
    ' "${SIG_CONTENT}"
    rm -f /tmp/agentlink-release-meta.json
    echo "Updated /var/www/agentlink-updates/latest.json:"
    curl -fsS "https://${SITE_DOMAIN}/updates/latest.json"
  } || {
    rm -f /tmp/agentlink-release-meta.json
    echo "Warning: Could not auto-sync latest.json from GitHub Release." >&2
  }
fi
