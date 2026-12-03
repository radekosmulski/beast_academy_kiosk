#!/bin/sh
# Launched by cage for the kiosk user. When Chromium exits, cage exits, the
# login shell ends, and getty's autologin starts everything again.
HOME_URL="http://127.0.0.1:${MM_PORT:-8080}/"

# Wait (up to 30 s) for the bank server so the home screen loads first time.
i=0
while [ $i -lt 30 ] && ! curl -sf "${HOME_URL}api/status" >/dev/null 2>&1; do
  i=$((i + 1)); sleep 1
done

exec chromium \
  --kiosk \
  --no-first-run \
  --noerrdialogs \
  --disable-session-crashed-bubble \
  --disable-features=Translate,MediaRouter \
  --password-store=basic \
  --ozone-platform=wayland \
  --enable-features=VaapiVideoDecodeLinuxGL \
  --user-data-dir="$HOME/.config/math-minutes-browser" \
  "$HOME_URL"
