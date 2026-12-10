# Beast Academy Kiosk (Math Minutes)

A locked-down laptop that does two things: Beast Academy and YouTube Kids.
Finishing Beast Academy lessons earns YouTube minutes, which go into a bank
and are spent while watching.

- **Earning:** 1 minute per correct problem, capped at 10 per lesson, then
  multiplied by 1.5, so a lesson earns up to 15 minutes. A retake of a
  lesson she's finished before earns half. All of this can be changed on the
  parent page.
- **Spending:** a countdown runs while YouTube Kids is open. When it hits
  zero, the kiosk goes back to the home screen.
- **Parent page:** `http://kiosk.local:8080/parent` from any phone or
  computer at home. You can see the history, credit a lesson and add or
  remove minutes. It's protected by a PIN.

## How it works

```
 ┌────────────── Debian 13, no desktop ──────────────┐
 │  getty autologin (user "kiosk")                    │
 │    └─ cage (single-app Wayland compositor)         │
 │         └─ Chromium --kiosk                        │
 │              • managed policy: only allowed sites, │
 │                no devtools/incognito/downloads     │
 │              • force-installed extension:          │
 │                  - Home button on every page       │
 │                  - YouTube Kids countdown          │
 │                  - Beast Academy lesson detector   │
 │                        │ HTTP (localhost + token)  │
 │  math-minutes.service  ▼                           │
 │    bank.py: SQLite ledger, home screen,            │
 │             parent page, serves the extension      │
 └────────────────────────────────────────────────────┘
```

| Path | What it is |
|---|---|
| `server/bank.py` | The bank server (Python standard library only) |
| `server/static/` | Kiosk home screen and parent page |
| `extension/` | Chromium extension (Manifest V3) |
| `extension/detector.js` | Spots a finished lesson from Beast Academy's `completedByBlockID` response and counts the correct answers |
| `tools/pack_crx.py` | Signs the extension as a CRX so Chromium can force-install it |
| `tools/volume-keys.py` | Makes the laptop's volume keys work (the kiosk compositor ignores them) |
| `config/` | Chromium lockdown policy and the systemd unit |
| `kiosk/` | Kiosk session startup |
| `install.sh` | Sets everything up |

## Install

On a fresh Debian 13 install with no desktop, logged in as your own (sudo)
user:

```sh
sudo apt install -y git
git clone https://github.com/radekosmulski/beast_academy_kiosk.git
cd beast_academy_kiosk
sudo ./install.sh
```

The first run asks you to pick a parent PIN. When it finishes, the laptop
screen switches to the kiosk home screen.

**First time only:** on the kiosk, open Beast Academy and sign in as your
daughter. Then open YouTube Kids and sign in, or set it up without signing
in. Logins are remembered after that.

## Updating

```sh
cd beast_academy_kiosk && git pull && sudo ./install.sh
```

Re-running is safe. It keeps the PIN, the bank and the settings, and it
reloads the kiosk.

## Settings

You can change the earning rules on the parent page under **Earning rules**.
They're saved in the bank database, so re-running the installer keeps them.

| Rule | Starting value |
|---|---|
| Minutes per correct problem | 1 |
| Cap per lesson | 10 minutes |
| Multiplier (applied after the cap) | 1.5, so up to 15 minutes per lesson |
| Retakes earn minutes | On. Turn it off so a retake only earns the improvement on her best score |
| A retake earns | 50% of a new lesson |

A lesson counts as a retake if Beast Academy lists an earlier completed
attempt of it, including ones from before the kiosk existed, or if the kiosk
has credited it before.

## Troubleshooting

- Server logs: `journalctl -u math-minutes -f`
- Kiosk session logs: `journalctl _UID=$(id -u kiosk) -b`
- Restart the kiosk screen: `sudo systemctl restart getty@tty1`
- Volume keys not working: `journalctl -u math-minutes-volume -b`
- A site or video doesn't load: it's probably blocked by the allowlist in
  `config/chromium-policy.json.in`. Add the domain and re-run the installer.
