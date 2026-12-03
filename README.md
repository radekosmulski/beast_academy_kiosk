# Beast Academy Kiosk (Math Minutes)

A locked-down laptop that does two things: Beast Academy and YouTube Kids.
Finishing Beast Academy lessons earns YouTube minutes, which go into a bank
and are spent while watching.

- **Earning:** 1 minute per correct problem, up to 10 minutes per lesson.
  Each lesson can earn at most 10 minutes in total, so a retake only earns
  the improvement on her best score.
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
| `extension/detector.js` | **Placeholder.** Rules for spotting a finished lesson, to be written from a HAR recording |
| `tools/pack_crx.py` | Signs the extension as a CRX so Chromium can force-install it |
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

`/etc/math-minutes/config.json` holds `minutes_per_problem` and
`max_minutes_per_lesson`. After changing them, run
`sudo systemctl restart math-minutes`.

## Troubleshooting

- Server logs: `journalctl -u math-minutes -f`
- Kiosk session logs: `journalctl _UID=$(id -u kiosk) -b`
- Restart the kiosk screen: `sudo systemctl restart getty@tty1`
- A site or video doesn't load: it's probably blocked by the allowlist in
  `config/chromium-policy.json.in`. Add the domain and re-run the installer.
