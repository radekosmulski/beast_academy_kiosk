#!/usr/bin/env python3
"""Make the laptop's volume keys work in the kiosk.

The kiosk compositor (cage) doesn't handle media keys, so this small service
reads them straight from the keyboard and adjusts PipeWire's volume with
wpctl. Runs as the kiosk user (it needs that user's audio session) with the
'input' group added so it can read /dev/input.
"""
import select
import subprocess
import sys
import time

import evdev
from evdev import ecodes as e

STEP = "5%"
MAX_VOLUME = "1.0"  # 100%; above that laptop speakers just distort
SINK = "@DEFAULT_AUDIO_SINK@"

ACTIONS = {
    e.KEY_VOLUMEUP: [["wpctl", "set-mute", SINK, "0"],
                     ["wpctl", "set-volume", "-l", MAX_VOLUME, SINK, STEP + "+"]],
    e.KEY_VOLUMEDOWN: [["wpctl", "set-volume", SINK, STEP + "-"]],
    e.KEY_MUTE: [["wpctl", "set-mute", SINK, "toggle"]],
}


def find_devices():
    devices = []
    for path in evdev.list_devices():
        try:
            dev = evdev.InputDevice(path)
        except OSError:
            continue
        keys = dev.capabilities().get(e.EV_KEY, [])
        if any(k in keys for k in ACTIONS):
            devices.append(dev)
        else:
            dev.close()
    return devices


def run(code, value):
    if code == e.KEY_MUTE and value != 1:  # don't toggle repeatedly while held
        return
    for cmd in ACTIONS[code]:
        subprocess.run(cmd, check=False, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def main():
    while True:
        devices = find_devices()
        if not devices:
            time.sleep(5)
            continue
        print("listening on:", ", ".join(d.name for d in devices), flush=True)
        try:
            while True:
                ready, _, _ = select.select(devices, [], [])
                for dev in ready:
                    for ev in dev.read():
                        # value 1 = press, 2 = held (auto-repeat)
                        if ev.type == e.EV_KEY and ev.value in (1, 2) and ev.code in ACTIONS:
                            run(ev.code, ev.value)
        except OSError as exc:  # a device went away; rescan
            print("input error, rescanning:", exc, file=sys.stderr, flush=True)
        finally:
            for dev in devices:
                try:
                    dev.close()
                except OSError:
                    pass
        time.sleep(1)


if __name__ == "__main__":
    main()
