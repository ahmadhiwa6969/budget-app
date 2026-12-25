#!/usr/bin/env python3
"""TEMPORARY measurement: who gets a press on Continue, over many fresh boots."""
import re, subprocess, sys, threading, time
from pathlib import Path
from phone import APP, Failed, Phone

HERE = Path(__file__).parent
apk, out, minutes, *screen = sys.argv[1:]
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
    """Which windows hold the touch while the finger is down."""
    finger = subprocess.Popen(["adb", "shell", f"input swipe {x} {y} {x} {y} 2500"])
    time.sleep(1.2)
    t = quiet("dumpsys input")
    finger.wait()
    block = re.search(r"TouchStates:[\s\S]*?\n  Display: ", t)
    return re.findall(r"name='([^']*)'[^\n]*targetFlags=([^\n]*)", block[0]) if block else "?", (block[0][:1500] if block else "")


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
    say(tag, "TALL" if tall else "normal", "bar", now, "nav inset", nav, "button", b.box, "centre", y)
    who, raw = held(x, y)
    went = step(p, "Budget name")
    say(tag, "hold at centre ->", who, "app went on:", went)
    if not tall:
        return False
    print(raw)
    p.shot("tall"); (p.out / f"{tag}-input.txt").write_text(quiet("dumpsys input")); (p.out / f"{tag}-win.txt").write_text(quiet("dumpsys window windows"))
    d = quiet(f"dumpsys activity service {LAUNCHER}/com.android.quickstep.TouchInteractionService")
    (p.out / f"{tag}-launcher.txt").write_text(d)
    p.shot("before-presses")
    if not went:
        for name, cmd in (("swipe80 centre", f"input swipe {x} {y} {x} {y} 80"), ("input tap centre", f"input tap {x} {y}"),
                          ("swipe80 above the bar", f"input swipe {x} {top - 12} {x} {top - 12} 80")):
            p.sh(cmd); ok = step(p, "Budget name", 5)
            say(tag, name, cmd, "app went on:", ok, "bar", bar())
            if ok: break
    p.home(); time.sleep(3); say(tag, "after Home", bar())
    p.open(); time.sleep(3); say(tag, "back in the app", bar())
    time.sleep(20); say(tag, "20 s later", bar())
    p.sh(f"am force-stop {LAUNCHER}"); time.sleep(8); say(tag, "launcher restarted", bar())
    return True


n = 0
seen = []
while time.monotonic() < END:
    n += 1
    tag = f"boot{n}"
    stop = threading.Event()
    t = threading.Thread(target=trace, args=(stop, tag), daemon=True); t.start()
    began = time.monotonic()
    r = subprocess.run([str(HERE / "start-emulator.sh"), *screen], capture_output=True, text=True)
    say(tag, "started", r.returncode, f"{time.monotonic() - began:.0f} s", " | ".join(r.stdout.strip().splitlines()[-4:]))
    try:
        p = Phone(Path(out) / tag)
        p.adb("install", "-r", apk, timeout=300); p.settle()
        seen.append(case(p, tag))
        log = p.adb("logcat", "-d", "-v", "time").decode(errors="replace")
        if seen[-1]: (p.out / "logcat.txt").write_text(log)
        for i in range(4):  # the same switch, on a phone at rest
            p.sh(f"cmd overlay enable-exclusive --category {NAV}gestural"); time.sleep(4)
            p.sh(f"cmd overlay enable-exclusive --category {NAV}threebutton"); time.sleep(4)
            say(tag, "switch at rest", i, bar())
    except Exception as e:  # noqa: BLE001
        say(tag, "ERROR", type(e).__name__, str(e)[:300])
    stop.set(); t.join()
    subprocess.run(["adb", "emu", "kill"], capture_output=True); time.sleep(6)
    subprocess.run("pkill -9 -f qemu-system; sleep 2", shell=True)
say("SUM", n, "boots, tall:", sum(bool(s) for s in seen))
