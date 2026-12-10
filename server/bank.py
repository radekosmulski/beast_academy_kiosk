#!/usr/bin/env python3
"""Math Minutes bank server.

Keeps the minute bank (an append-only ledger in SQLite), serves the kiosk
home screen and the parent page, and hosts the browser extension so Chromium
can force-install it. Standard library only, so it runs on a bare Debian.

Usage:
  bank.py serve --config /etc/math-minutes/config.json
  printf '%s' 1234 | bank.py hash-pin
"""
import argparse
import hashlib
import hmac
import json
import secrets
import sqlite3
import sys
import threading
import time
from http import HTTPStatus
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

HERE = Path(__file__).resolve().parent
STATIC = HERE / "static"

DEFAULTS = {
    "port": 8080,
    "db_path": "/var/lib/math-minutes/bank.db",
    "www_dir": "/var/lib/math-minutes/www",
}

# Earning rules. Starting values; the parent page can change them at any time
# (saved in the database, so they survive re-running the installer).
RULE_DEFAULTS = {
    "minutes_per_problem": 1.0,     # per correct problem...
    "max_minutes_per_lesson": 10.0, # ...capped per lesson...
    "multiplier": 1.5,              # ...then multiplied (1.5 -> up to 15 min)
    "repeat_lessons_earn": True,    # False: retakes only earn the improvement
    "repeat_multiplier": 0.5,       # with repeats on, a retake earns this share
}
RULE_LIMITS = {
    "minutes_per_problem": (0, 10),
    "max_minutes_per_lesson": (0, 120),
    "multiplier": (0, 10),
    "repeat_multiplier": (0, 1),
}
REPEAT_GUARD = 120  # ignore a second report of the same lesson within 2 min

SCHEMA = """
CREATE TABLE IF NOT EXISTS ledger (
    id      INTEGER PRIMARY KEY,
    ts      REAL NOT NULL,
    kind    TEXT NOT NULL,          -- earn | spend | adjust
    seconds REAL NOT NULL,          -- positive adds time, negative removes it
    lesson  TEXT,
    note    TEXT
);
CREATE TABLE IF NOT EXISTS lesson_credit (
    lesson       TEXT PRIMARY KEY,
    seconds      REAL NOT NULL,     -- total ever credited for this lesson
    best_correct INTEGER,
    total        INTEGER,
    updated      REAL
);
CREATE TABLE IF NOT EXISTS credited_attempt (
    attempt TEXT PRIMARY KEY,       -- e.g. Beast Academy result id
    lesson  TEXT,
    ts      REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT);
"""

SPEND_TICK_MAX = 30       # seconds a single tick may claim
SPEND_GAP = 60            # ticks further apart than this start a new session
SPEND_MERGE_WINDOW = 120  # merge spend ticks into one ledger row


# ---------------------------------------------------------------- PIN hashing

def hash_pin(pin, iterations=200_000):
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", pin.encode(), salt, iterations)
    return f"pbkdf2${iterations}${salt.hex()}${digest.hex()}"


def verify_pin(pin, stored):
    try:
        _, iterations, salt_hex, digest_hex = stored.split("$")
        digest = hashlib.pbkdf2_hmac(
            "sha256", pin.encode(), bytes.fromhex(salt_hex), int(iterations))
        return hmac.compare_digest(digest.hex(), digest_hex)
    except (ValueError, AttributeError):
        return False


# ----------------------------------------------------------------------- bank

class Bank:
    def __init__(self, cfg):
        self.cfg = cfg
        self.lock = threading.Lock()
        Path(cfg["db_path"]).parent.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(cfg["db_path"], check_same_thread=False,
                                  isolation_level=None)
        self.db.row_factory = sqlite3.Row
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.executescript(SCHEMA)

    # -- helpers
    def _balance(self):
        row = self.db.execute("SELECT COALESCE(SUM(seconds), 0) FROM ledger").fetchone()
        return max(0.0, row[0])

    def _state(self, key, default=None):
        row = self.db.execute("SELECT value FROM state WHERE key=?", (key,)).fetchone()
        return row[0] if row else default

    def _set_state(self, key, value):
        self.db.execute("INSERT INTO state(key, value) VALUES(?, ?) "
                        "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                        (key, str(value)))

    def _rules(self):
        rules = dict(RULE_DEFAULTS)
        for key in rules:  # config.json can override the starting values
            if key in self.cfg:
                rules[key] = self.cfg[key]
        rules.update(json.loads(self._state("rules", "{}")))
        rules["max_minutes_per_lesson_total"] = round(
            float(rules["max_minutes_per_lesson"]) * float(rules["multiplier"]), 2)
        return rules

    def _lesson_value(self, correct, rules):
        rate = float(rules["minutes_per_problem"]) * 60
        cap = float(rules["max_minutes_per_lesson"]) * 60
        return min(cap, max(0, int(correct)) * rate) * float(rules["multiplier"])

    # -- public
    def rules(self):
        with self.lock:
            return self._rules()

    def set_rules(self, changes):
        with self.lock:
            saved = json.loads(self._state("rules", "{}"))
            for key, value in changes.items():
                if key in RULE_LIMITS:
                    lo, hi = RULE_LIMITS[key]
                    value = float(value)
                    if not lo <= value <= hi:
                        raise ValueError(f"{key} must be between {lo} and {hi}")
                    saved[key] = value
                elif key == "repeat_lessons_earn":
                    saved[key] = bool(value)
            self._set_state("rules", json.dumps(saved))
            return self._rules()

    def balance(self):
        with self.lock:
            return self._balance()

    def earn(self, lesson, correct, total=None, note=None, attempt=None, repeat=False):
        """Credit a lesson. Returns (seconds earned, balance, was it a retake).

        A lesson is a retake if the caller says so (Beast Academy lists an
        earlier completed attempt) or this bank has credited it before.
        With repeat_lessons_earn on, a retake earns repeat_multiplier of the
        usual value (a duplicate report within 2 minutes earns nothing).
        With it off, a lesson can earn at most its full value in total, so a
        retake only earns the improvement over the best attempt.
        An attempt id is only ever credited once."""
        now = time.time()
        with self.lock:
            if attempt:
                if self.db.execute("SELECT 1 FROM credited_attempt WHERE attempt=?",
                                   (attempt,)).fetchone():
                    return 0.0, self._balance(), bool(repeat)
                self.db.execute("INSERT INTO credited_attempt(attempt, lesson, ts) VALUES(?, ?, ?)",
                                (attempt, lesson, now))
            rules = self._rules()
            target = self._lesson_value(correct, rules)
            if lesson:
                row = self.db.execute(
                    "SELECT seconds, best_correct, updated FROM lesson_credit WHERE lesson=?",
                    (lesson,)).fetchone()
                prev = row["seconds"] if row else 0.0
                best = max(int(correct), row["best_correct"] or 0) if row else int(correct)
                repeat = bool(repeat) or row is not None
                if not rules["repeat_lessons_earn"]:
                    delta = max(0.0, target - prev)
                elif row and now - (row["updated"] or 0) < REPEAT_GUARD:
                    delta = 0.0
                elif repeat:
                    delta = target * float(rules["repeat_multiplier"])
                else:
                    delta = target
                self.db.execute(
                    "INSERT INTO lesson_credit(lesson, seconds, best_correct, total, updated) "
                    "VALUES(?, ?, ?, ?, ?) ON CONFLICT(lesson) DO UPDATE SET "
                    "seconds=excluded.seconds, best_correct=excluded.best_correct, "
                    "total=COALESCE(excluded.total, total), updated=excluded.updated",
                    (lesson, prev + delta, best, total, now))
            else:
                repeat = bool(repeat)
                delta = target * float(rules["repeat_multiplier"]) if repeat else target
            if delta > 0:
                note = note or f"{int(correct)} correct" + (f" of {total}" if total else "")
                if repeat and rules["repeat_lessons_earn"]:
                    note += f" · retake ({round(float(rules['repeat_multiplier']) * 100)}%)"
                self.db.execute(
                    "INSERT INTO ledger(ts, kind, seconds, lesson, note) VALUES(?, 'earn', ?, ?, ?)",
                    (now, delta, lesson, note))
            return delta, self._balance(), repeat

    def spend(self, requested):
        """Deduct watched time. Ticks are clamped to wall-clock time since the
        previous tick, so two open tabs can't double-charge and a tampered
        tick can't claim more than real time."""
        requested = max(0.0, min(float(requested), SPEND_TICK_MAX))
        now = time.time()
        with self.lock:
            last = float(self._state("last_spend_at", 0))
            gap = now - last
            amount = min(requested, gap) if 0 <= gap < SPEND_GAP else requested
            amount = min(amount, self._balance())
            self._set_state("last_spend_at", now)
            if amount > 0:
                row = self.db.execute(
                    "SELECT id, ts FROM ledger ORDER BY id DESC LIMIT 1").fetchone()
                if row and self.db.execute(
                        "SELECT kind FROM ledger WHERE id=?", (row["id"],)).fetchone()[0] == "spend" \
                        and now - row["ts"] < SPEND_MERGE_WINDOW:
                    self.db.execute("UPDATE ledger SET seconds = seconds - ?, ts = ? WHERE id=?",
                                    (amount, now, row["id"]))
                else:
                    self.db.execute(
                        "INSERT INTO ledger(ts, kind, seconds, note) VALUES(?, 'spend', ?, 'YouTube Kids')",
                        (now, -amount))
            return self._balance()

    def adjust(self, seconds, note):
        with self.lock:
            if seconds < 0:  # never take the balance below zero
                seconds = -min(-seconds, self._balance())
            if seconds:
                self.db.execute(
                    "INSERT INTO ledger(ts, kind, seconds, note) VALUES(?, 'adjust', ?, ?)",
                    (time.time(), seconds, note or "Parent adjustment"))
            return self._balance()

    def ledger(self, limit=100, kind=None):
        with self.lock:
            if kind:
                rows = self.db.execute(
                    "SELECT * FROM ledger WHERE kind=? ORDER BY id DESC LIMIT ?", (kind, limit))
            else:
                rows = self.db.execute("SELECT * FROM ledger ORDER BY id DESC LIMIT ?", (limit,))
            return [dict(r) for r in rows]


# -------------------------------------------------------------------- server

class Handler(BaseHTTPRequestHandler):
    server_version = "MathMinutes/0.1"
    bank: Bank = None
    cfg: dict = None

    # -- plumbing
    def log_message(self, fmt, *args):
        sys.stderr.write("%s %s\n" % (self.address_string(), fmt % args))

    def _send(self, status, body, ctype="application/json", headers=None):
        data = body if isinstance(body, bytes) else body.encode()
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def _json(self, obj, status=HTTPStatus.OK, headers=None):
        self._send(status, json.dumps(obj), headers=headers)

    def _error(self, status, msg):
        self._json({"error": msg}, status)

    def _body(self):
        length = int(self.headers.get("Content-Length") or 0)
        if length > 1_000_000:
            raise ValueError("body too large")
        raw = self.rfile.read(length) if length else b"{}"
        return json.loads(raw or b"{}")

    def _file(self, path, ctype):
        try:
            self._send(HTTPStatus.OK, Path(path).read_bytes(), ctype)
        except FileNotFoundError:
            self._error(HTTPStatus.NOT_FOUND, "not found")

    def _is_local(self):
        return self.client_address[0] in ("127.0.0.1", "::1", "::ffff:127.0.0.1")

    def _kiosk_ok(self):
        """Earning and spending only from the kiosk's own extension."""
        token = self.headers.get("X-Kiosk-Token", "")
        return self._is_local() and hmac.compare_digest(token, self.cfg["kiosk_token"])

    # -- parent session cookie
    def _make_session(self):
        exp = int(time.time()) + 30 * 86400
        sig = hmac.new(self.cfg["secret"].encode(), f"parent:{exp}".encode(),
                       hashlib.sha256).hexdigest()
        return f"{exp}.{sig}"

    def _parent_ok(self):
        cookie = SimpleCookie(self.headers.get("Cookie", ""))
        if "mm_parent" not in cookie:
            return False
        try:
            exp, sig = cookie["mm_parent"].value.split(".")
            good = hmac.new(self.cfg["secret"].encode(), f"parent:{exp}".encode(),
                            hashlib.sha256).hexdigest()
            return int(exp) > time.time() and hmac.compare_digest(sig, good)
        except ValueError:
            return False

    # -- routes
    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        path = urlparse(self.path).path
        www = Path(self.cfg["www_dir"])
        if path in ("/", "/index.html"):
            return self._file(STATIC / "home.html", "text/html; charset=utf-8")
        if path == "/parent":
            return self._file(STATIC / "parent.html", "text/html; charset=utf-8")
        if path == "/api/status":
            return self._json({"balance_seconds": self.bank.balance(),
                               "recent": self.bank.ledger(5, kind="earn"),
                               "rules": self.bank.rules()})
        if path == "/api/parent/ledger":
            if not self._parent_ok():
                return self._error(HTTPStatus.UNAUTHORIZED, "login required")
            q = parse_qs(urlparse(self.path).query)
            limit = min(int(q.get("limit", ["200"])[0]), 2000)
            return self._json({"balance_seconds": self.bank.balance(),
                               "ledger": self.bank.ledger(limit),
                               "rules": self.bank.rules()})
        if path == "/extension/update.xml":
            return self._file(www / "update.xml", "text/xml")
        if path == "/extension/math-minutes.crx":
            return self._file(www / "math-minutes.crx", "application/x-chrome-extension")
        self._error(HTTPStatus.NOT_FOUND, "not found")

    def do_POST(self):
        path = urlparse(self.path).path
        try:
            body = self._body()
        except (ValueError, json.JSONDecodeError):
            return self._error(HTTPStatus.BAD_REQUEST, "bad json")

        # kiosk extension endpoints
        if path in ("/api/earn", "/api/spend"):
            if not self._kiosk_ok():
                return self._error(HTTPStatus.FORBIDDEN, "forbidden")
            if path == "/api/spend":
                return self._json({"balance_seconds": self.bank.spend(body.get("seconds", 0))})
            lesson = str(body.get("lesson") or "").strip()
            if not lesson:
                return self._error(HTTPStatus.BAD_REQUEST, "lesson required")
            attempt = str(body.get("attempt") or "").strip() or None
            earned, bal, repeat = self.bank.earn(
                lesson, int(body.get("correct", 0)), body.get("total"), body.get("note"),
                attempt, bool(body.get("repeat")))
            return self._json({"earned_seconds": earned, "balance_seconds": bal, "repeat": repeat})

        # parent endpoints
        if path == "/api/parent/login":
            if verify_pin(str(body.get("pin", "")), self.cfg["parent_pin_hash"]):
                cookie = (f"mm_parent={self._make_session()}; Path=/; HttpOnly; "
                          f"SameSite=Strict; Max-Age={30 * 86400}")
                return self._json({"ok": True}, headers={"Set-Cookie": cookie})
            time.sleep(1.5)  # slow down guessing
            return self._error(HTTPStatus.UNAUTHORIZED, "wrong PIN")
        if path == "/api/parent/logout":
            return self._json({"ok": True},
                              headers={"Set-Cookie": "mm_parent=; Path=/; Max-Age=0"})
        if not self._parent_ok():
            return self._error(HTTPStatus.UNAUTHORIZED, "login required")
        if path == "/api/parent/adjust":
            try:
                seconds = float(body.get("minutes", 0)) * 60
            except (TypeError, ValueError):
                return self._error(HTTPStatus.BAD_REQUEST, "minutes must be a number")
            return self._json({"balance_seconds": self.bank.adjust(seconds, body.get("note"))})
        if path == "/api/parent/rules":
            try:
                return self._json({"rules": self.bank.set_rules(body)})
            except (TypeError, ValueError) as e:
                return self._error(HTTPStatus.BAD_REQUEST, str(e))
        if path == "/api/parent/credit-lesson":
            correct = int(body.get("correct", 0))
            note = body.get("note") or f"Lesson credited by parent ({correct} correct)"
            earned, bal, repeat = self.bank.earn(None, correct, None, note,
                                                 repeat=bool(body.get("repeat")))
            return self._json({"earned_seconds": earned, "balance_seconds": bal, "repeat": repeat})
        self._error(HTTPStatus.NOT_FOUND, "not found")


def load_config(path):
    cfg = dict(DEFAULTS)
    cfg.update(json.loads(Path(path).read_text()))
    for key in ("kiosk_token", "secret", "parent_pin_hash"):
        if not cfg.get(key):
            sys.exit(f"config is missing {key}")
    return cfg


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("serve")
    s.add_argument("--config", default="/etc/math-minutes/config.json")
    s.add_argument("--host", default="0.0.0.0")
    sub.add_parser("hash-pin", help="read a PIN on stdin, print its hash")
    args = ap.parse_args()

    if args.cmd == "hash-pin":
        pin = sys.stdin.read().strip()
        if not pin:
            sys.exit("empty PIN")
        print(hash_pin(pin))
        return

    cfg = load_config(args.config)
    Handler.cfg = cfg
    Handler.bank = Bank(cfg)
    httpd = ThreadingHTTPServer((args.host, int(cfg["port"])), Handler)
    print(f"Math Minutes listening on {args.host}:{cfg['port']}", flush=True)
    httpd.serve_forever()


if __name__ == "__main__":
    main()
