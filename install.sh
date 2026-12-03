#!/usr/bin/env bash
# Math Minutes kiosk installer for Debian 13 (no desktop).
# Run from the repository folder:   sudo ./install.sh
# Safe to re-run after pulling updates: it keeps your PIN, bank and settings.
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR=/opt/math-minutes
DATA_DIR=/var/lib/math-minutes
CONF_DIR=/etc/math-minutes
CONF="$CONF_DIR/config.json"
KEY="$CONF_DIR/extension-key.pem"
POLICY_DIR=/etc/chromium/policies/managed
KIOSK_USER=kiosk
SVC_USER=mathminutes
PORT=8080

say() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }

[ "$(id -u)" -eq 0 ] || { echo "Please run with sudo:  sudo ./install.sh"; exit 1; }
. /etc/os-release
[ "${ID:-}" = debian ] || echo "Warning: this was written for Debian 13; continuing anyway."

# ----------------------------------------------------------------- packages
say "Installing packages (this takes a few minutes the first time)"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -y -q \
  chromium cage curl python3 python3-cryptography python3-evdev \
  avahi-daemon unattended-upgrades systemd-timesyncd \
  pipewire-audio wireplumber \
  intel-media-va-driver \
  fonts-noto-core fonts-noto-color-emoji
# Laptop sound firmware lives in non-free-firmware; fine if unavailable.
apt-get install -y -q firmware-sof-signed >/dev/null 2>&1 || true

# -------------------------------------------------------------------- users
say "Creating users"
id "$KIOSK_USER" >/dev/null 2>&1 || useradd -m -s /bin/bash -c "Kiosk" "$KIOSK_USER"
usermod -aG audio,video,render "$KIOSK_USER"
passwd -l "$KIOSK_USER" >/dev/null           # no password: autologin only
id "$SVC_USER" >/dev/null 2>&1 || \
  useradd --system --home-dir "$DATA_DIR" --no-create-home --shell /usr/sbin/nologin "$SVC_USER"

install -d -m 750 -o root -g "$SVC_USER" "$CONF_DIR"
install -d -m 750 -o "$SVC_USER" -g "$SVC_USER" "$DATA_DIR"
install -d -m 755 -o "$SVC_USER" -g "$SVC_USER" "$DATA_DIR/www"

# ------------------------------------------------------------------- config
if [ ! -f "$CONF" ]; then
  say "First-time setup: choose a parent PIN (used on the parent page)"
  while true; do
    read -r -s -p "Parent PIN (4+ digits): " PIN; echo
    read -r -s -p "Repeat PIN: " PIN2; echo
    if [ "$PIN" != "$PIN2" ]; then echo "PINs don't match, try again."
    elif [ "${#PIN}" -lt 4 ]; then echo "Use at least 4 characters."
    else break; fi
  done
  PIN_HASH="$(printf '%s' "$PIN" | python3 "$REPO_DIR/server/bank.py" hash-pin)"
  unset PIN PIN2
  PIN_HASH="$PIN_HASH" PORT="$PORT" python3 - "$CONF" <<'PY'
import json, os, secrets, sys
cfg = {
    "port": int(os.environ["PORT"]),
    "parent_pin_hash": os.environ["PIN_HASH"],
    "kiosk_token": secrets.token_urlsafe(32),
    "secret": secrets.token_urlsafe(32),
    "db_path": "/var/lib/math-minutes/bank.db",
    "www_dir": "/var/lib/math-minutes/www",
}
with open(sys.argv[1], "w") as f:
    json.dump(cfg, f, indent=2)
PY
fi
chown root:"$SVC_USER" "$CONF"
chmod 640 "$CONF"
PORT="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("port", 8080))' "$CONF")"
TOKEN="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["kiosk_token"])' "$CONF")"

# -------------------------------------------------------------- app files
say "Installing app to $APP_DIR"
rm -rf "$APP_DIR.new"
install -d "$APP_DIR.new"
cp -r "$REPO_DIR/server" "$REPO_DIR/extension" "$REPO_DIR/kiosk" "$REPO_DIR/tools" "$APP_DIR.new/"
chmod 755 "$APP_DIR.new/kiosk/start-browser.sh"
rm -rf "$APP_DIR"
mv "$APP_DIR.new" "$APP_DIR"

say "Packing the browser extension"
EXT_ID="$(python3 "$APP_DIR/tools/pack_crx.py" \
  --src "$APP_DIR/extension" --key "$KEY" --out-dir "$DATA_DIR/www" \
  --server "http://127.0.0.1:$PORT" --token "$TOKEN")"
chmod 600 "$KEY"
chown -R "$SVC_USER:$SVC_USER" "$DATA_DIR/www"
echo "Extension ID: $EXT_ID"

say "Writing Chromium lockdown policy"
install -d "$POLICY_DIR"
sed -e "s/__EXT_ID__/$EXT_ID/g" -e "s/__PORT__/$PORT/g" \
  "$REPO_DIR/config/chromium-policy.json.in" > "$POLICY_DIR/math-minutes.json"
chmod 644 "$POLICY_DIR/math-minutes.json"

# ----------------------------------------------------------------- services
say "Starting the bank server"
install -m 644 "$REPO_DIR/config/math-minutes.service" /etc/systemd/system/math-minutes.service
systemctl daemon-reload
systemctl enable math-minutes.service >/dev/null
systemctl restart math-minutes.service
systemctl enable --now avahi-daemon.service >/dev/null

say "Setting up the volume keys"
sed "s/__KIOSK_UID__/$(id -u "$KIOSK_USER")/" "$REPO_DIR/config/volume-keys.service" \
  > /etc/systemd/system/math-minutes-volume.service
systemctl daemon-reload
systemctl enable math-minutes-volume.service >/dev/null
systemctl restart math-minutes-volume.service

say "Setting up kiosk autologin"
install -d /etc/systemd/system/getty@tty1.service.d
cat > /etc/systemd/system/getty@tty1.service.d/autologin.conf <<EOF
[Service]
ExecStart=
ExecStart=-/sbin/agetty --autologin $KIOSK_USER --noclear %I \$TERM
EOF
install -m 644 -o "$KIOSK_USER" -g "$KIOSK_USER" "$REPO_DIR/kiosk/bash_profile" "/home/$KIOSK_USER/.bash_profile"

say "Turning on automatic security updates"
cat > /etc/apt/apt.conf.d/20auto-upgrades <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
EOF

# ------------------------------------------------------------------ restart
say "Restarting the kiosk"
systemctl daemon-reload
pkill -u "$KIOSK_USER" -x chromium 2>/dev/null || true   # picks up new policy/extension
systemctl restart getty@tty1.service

HOST="$(hostname)"
cat <<EOF

Done!

  Kiosk screen:  should show the Math Minutes home screen in a few seconds
  Parent page:   http://$HOST.local:$PORT/parent   (from your phone or computer)

First time only: on the kiosk, open Beast Academy and YouTube Kids once and
sign in, so the logins are remembered.

Logs:  journalctl -u math-minutes -f
EOF
