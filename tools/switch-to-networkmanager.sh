#!/usr/bin/env bash
# Switch the laptop's Wi-Fi from ifupdown (the Debian installer's default,
# which only knows one network) to NetworkManager, which remembers several
# networks (home Wi-Fi, a phone hotspot...) and joins whichever is around.
#
#   sudo ./tools/switch-to-networkmanager.sh
#
# Copies the current Wi-Fi name and password across, so nothing to type.
# Your SSH session will drop for ~10-30 s; reconnect with ssh <you>@kiosk.local.
# If the laptop isn't back online within 90 s, it rolls back automatically.
set -euo pipefail

[ "$(id -u)" -eq 0 ] || { echo "Please run with sudo."; exit 1; }
CONF=/etc/network/interfaces
IFACE="$(ls /sys/class/net | grep '^wl' | head -1 || true)"
[ -n "$IFACE" ] || { echo "No Wi-Fi interface found."; exit 1; }

if ! grep -qE '^\s*wpa-ssid' "$CONF"; then
  if systemctl is-active -q NetworkManager 2>/dev/null; then
    echo "Wi-Fi already looks like it's managed by NetworkManager. Nothing to do."
    exit 0
  fi
  echo "Couldn't find a wpa-ssid line in $CONF, so not changing anything."
  exit 1
fi

unquote() { sed -e 's/^"\(.*\)"$/\1/'; }
SSID="$(sed -nE 's/^\s*wpa-ssid\s+//p' "$CONF" | head -1 | unquote)"
PSK="$(sed -nE 's/^\s*wpa-psk\s+//p' "$CONF" | head -1 | unquote)"
echo "Current Wi-Fi: $SSID (on $IFACE)"

echo "==> Installing NetworkManager"
DEBIAN_FRONTEND=noninteractive apt-get install -y -q network-manager

echo "==> Saving \"$SSID\" in NetworkManager"
nmcli connection delete home >/dev/null 2>&1 || true
nmcli connection add type wifi con-name home ifname "$IFACE" ssid "$SSID" \
  wifi-sec.key-mgmt wpa-psk wifi-sec.psk "$PSK" \
  connection.autoconnect yes connection.autoconnect-priority 10 >/dev/null

# The handover runs as its own systemd unit so it survives the SSH drop.
cat > /run/mm-nm-handover.sh <<EOF
#!/bin/bash
set -u
cp "$CONF" "$CONF.ifupdown-backup"
ifdown "$IFACE" || true
cat > "$CONF" <<'EOT'
# Wi-Fi is managed by NetworkManager (see: nmcli connection show).
# The previous ifupdown setup is in /etc/network/interfaces.ifupdown-backup
source /etc/network/interfaces.d/*

auto lo
iface lo inet loopback
EOT
systemctl restart NetworkManager
for i in \$(seq 1 45); do
  if nmcli -t -f STATE general 2>/dev/null | grep -q '^connected'; then
    echo "Online via NetworkManager."
    exit 0
  fi
  sleep 2
done
echo "Not online after 90 s: rolling back to the old setup."
cp "$CONF.ifupdown-backup" "$CONF"
systemctl restart NetworkManager   # gives the interface back to ifupdown
ifup "$IFACE"
EOF
chmod 700 /run/mm-nm-handover.sh

echo
echo "==> Handing Wi-Fi over now. Your SSH session will freeze or drop."
echo "    Wait ~30 seconds, then reconnect:  ssh $(logname 2>/dev/null || echo you)@$(hostname).local"
echo "    Check what happened with:          journalctl -u mm-nm-handover"
sleep 2
systemd-run --unit=mm-nm-handover --collect /bin/bash /run/mm-nm-handover.sh >/dev/null
