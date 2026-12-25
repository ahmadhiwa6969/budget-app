#!/usr/bin/env python3
"""TEMPORARY measurement: who gets a press on Continue, over many fresh boots."""
import re, subprocess, sys, threading, time
from pathlib import Path
from phone import APP, Failed, Phone

HERE = Path(__file__).parent
script, apk, out, minutes, *screen = sys.argv[1:]
END = time.monotonic() + float(minutes) * 60
NAV = "com.android.internal.systemui.navbar."
LAUNCHER = "com.google.android.apps.nexuslauncher"


def say(*a): print("BAR ", time.strftime("%H:%M:%S"), *a, flush=True)


def quiet(cmd):
    try:
        return subprocess.run(["adb", "shell", cmd], capture_output=True, timeout=30).stdout.decode(errors="replace")
    except subprocess.TimeoutExpired:
        return ""


def bar(text=None):
    """top of the touchable region, and the flags"""
    line = next((l for l in (text or quiet("dumpsys input")).splitlines() if " Taskbar, id" in l), "")
    m = re.search(r"touchableRegion=(\S+?),? ", line)
    return (m[1] if m else "none") + (" OUTSIDE" if "WATCH_OUTSIDE" in line else "")


def trace(stop, tag):
    last = None
    while not stop.is_set():
        now = bar()
        if now != last:
            say(tag, "trace", now)
            last = now
        stop.wait(0.4)


def held(x, y):
    """What the dispatcher says about the touch while the finger is down."""
    finger = subprocess.Popen(["adb", "shell", f"input swipe {x} {y} {x} {y} 4000"])
    time.sleep(2)
    t = quiet("dumpsys input")
    finger.wait()
    a = t.find("TouchStates")
    return re.findall(r"name='([^']*)'", t[a:t.find("  Display: 0\n", a)]), t[a:a + 900]


def step(p, what, s=6):
    try:
        p.see(what, seconds=s); return True
    except Failed:
        return False


def case(p, tag):
    p.wipe(); p.open(); p.see("Welcome", seconds=60)
    b = p.see("Continue"); x, y = b.center
    now = bar(); nav = p.bars().get("navigationBars")
    top = int(re.search(r",(\d+)\]", now)[1]) if "[" in now else 0
    tall = nav and top < nav[1]
    say(tag, "TALL" if tall else "normal", "bar", now, "nav inset", nav, "centre", y)
    if tall:
        (p.out / f"{tag}-input.txt").write_text(quiet("dumpsys input"))
        who, raw = held(x, y)
        say(tag, "finger on the centre is held by", who, "app went on:", step(p, "Budget name"))
        print(raw)
    try:
        p.tap("Continue"); say(tag, "tap: pressed, app went on:", step(p, "Budget name", 10))
    except Failed as e:
        say(tag, "tap: REFUSED", e)
    if tall and not step(p, "Budget name", 1):
        who, raw = held(x, top - 12)
        say(tag, "finger above the bar is held by", who, "app went on:", step(p, "Budget name"))
    return tall


n = 0
seen = []
while time.monotonic() < END:
    n += 1
    tag = f"boot{n}"
    stop = threading.Event()
    t = threading.Thread(target=trace, args=(stop, tag), daemon=True); t.start()
    began = time.monotonic()
    r = subprocess.run([str(HERE / script), *screen], capture_output=True, text=True)
    say(tag, "started", r.returncode, f"{time.monotonic() - began:.0f} s", " | ".join(r.stdout.strip().splitlines()[-4:]))
    try:
        p = Phone(Path(out) / tag)
        p.adb("install", "-r", apk, timeout=300); p.settle()
        seen.append(case(p, tag))
    except Exception as e:  # noqa: BLE001
        say(tag, "ERROR", type(e).__name__, str(e)[:300])
    stop.set(); t.join()
    subprocess.run(["adb", "emu", "kill"], capture_output=True); time.sleep(6)
    subprocess.run("pkill -9 -f qemu-system; sleep 2", shell=True)
say("SUM", n, "boots, tall:", sum(bool(s) for s in seen))
