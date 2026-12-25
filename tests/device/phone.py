"""Drives the phone (emulator) over adb. It sees what uiautomator sees, and touches only what a finger could reach."""

import re
import shlex
import struct
import subprocess
import time
import xml.etree.ElementTree as ET
from dataclasses import dataclass, field
from pathlib import Path

APP = "app.budget.personal.devicetest"
Box = tuple[int, int, int, int]  # left, top, right, bottom
What = str | re.Pattern[str]


class Failed(AssertionError):
    """The phone doesn't show what the journey expects."""


@dataclass
class Node:
    text: str
    desc: str
    id: str
    package: str
    enabled: bool
    checked: bool
    selected: bool
    box: Box
    children: list["Node"] = field(default_factory=list)

    def all(self):
        yield self
        for child in self.children:
            yield from child.all()

    def is_called(self, what: What) -> bool:
        names = (self.text, self.desc)
        return what in names if isinstance(what, str) else any(what.search(n) for n in names if n)

    @property
    def center(self) -> tuple[int, int]:
        left, top, right, bottom = self.box
        return (left + right) // 2, (top + bottom) // 2


def _box(text: str) -> Box:
    return tuple(map(int, re.findall(r"-?\d+", text)))  # type: ignore[return-value]


def _node(e: ET.Element) -> Node:
    get = lambda name: e.get(name, "")
    return Node(
        text=get("text"),
        desc=get("content-desc"),
        id=get("resource-id").rsplit("/", 1)[-1],
        package=get("package"),
        enabled=get("enabled") != "false",
        checked=get("checked") == "true",
        selected=get("selected") == "true",
        box=_box(get("bounds") or "[0,0][0,0]"),
        children=[_node(c) for c in e],
    )


class Phone:
    def __init__(self, out: Path):
        self.out = out
        self.shots = 0
        self.xml = ""
        out.mkdir(parents=True, exist_ok=True)

    # ---------- adb ----------

    def adb(self, *args: str, timeout: float = 60) -> bytes:
        done = subprocess.run(["adb", *args], capture_output=True, timeout=timeout)
        if done.returncode:
            raise RuntimeError(f"adb {' '.join(args)}: {(done.stderr or done.stdout).decode(errors='replace').strip()}")
        return done.stdout

    def sh(self, command: str, timeout: float = 60) -> str:
        return self.adb("shell", command, timeout=timeout).decode(errors="replace").strip()

    # ---------- Looking ----------

    def screen(self) -> Node:
        """The window in front. uiautomator waits until it is at rest; while something spins there is none, so it is asked again."""
        said = ""
        for _ in range(10):
            said = self.adb("exec-out", "uiautomator dump /dev/tty 2>&1 || true").decode(errors="replace")
            start, end = said.find("<?xml"), said.rfind("</hierarchy>")
            if start >= 0 and end > start:
                self.xml = said[start : end + len("</hierarchy>")]
                return _node(ET.fromstring(self.xml))
        raise Failed(f"The screen can't be read: {said[:200]}")

    def find(self, what: What | None = None, *, id: str | None = None, within: str | None = None, on: Node | None = None) -> list[Node]:
        nodes = [n for n in (on or self.screen()).all() if n.box[2] > n.box[0] and n.box[3] > n.box[1]]
        if within:
            # By their places: React Native makes the children of a plain view its neighbours.
            frames = [n.box for n in nodes if n.id == within]
            nodes = [n for n in nodes if any(f[0] <= n.box[0] and f[1] <= n.box[1] and n.box[2] <= f[2] and n.box[3] <= f[3] for f in frames)]
        return [n for n in nodes if (what is None or n.is_called(what)) and (id is None or n.id == id)]

    def until(self, check, says: str, seconds: float = 25):
        """The first answer of `check` that isn't empty."""
        end = time.monotonic() + seconds
        while True:
            answer = check()
            if answer:
                return answer
            if time.monotonic() > end:
                raise Failed(says)

    def see(self, what: What | None = None, *, seconds: float = 25, **where) -> Node:
        return self.until(lambda: self.find(what, **where), f"Not on the screen: {what!r} {where or ''}", seconds)[0]

    def gone(self, what: What | None = None, **where) -> None:
        self.until(lambda: not self.find(what, **where), f"Still on the screen: {what!r} {where or ''}")

    def never(self, what: What, **where) -> None:
        """For a screen that is complete: something else was seen on it first."""
        if self.find(what, **where):
            raise Failed(f"Should not be on the screen: {what!r}")

    def bars(self) -> dict[str, Box]:
        """What Android draws over the app: `navigationBars`, and `ime` while the keyboard is open."""
        found: dict[str, Box] = {}
        for kind, frame, shown in re.findall(
            r"InsetsSource[^\n]*?m?type=(\w+) m?frame=(\[[-\d,]+\]\[[-\d,]+\]) (?:visibleFrame=\S+ )?m?visible=(true|false)", self.sh("dumpsys window displays"), re.I
        ):
            if shown == "true" and kind not in found and _box(frame)[3] > _box(frame)[1]:
                found[kind] = _box(frame)
        return found

    def is_free(self, node: Node) -> str | None:
        """What covers the node, if something does."""
        for kind, bar in self.bars().items():
            if kind in ("ime", "navigationBars") and node.box[3] > bar[1]:
                return "the keyboard" if kind == "ime" else "the navigation bar"
        return None

    def keyboard(self, is_open: bool = True) -> None:
        self.until(lambda: ("ime" in self.bars()) == is_open, "The keyboard should be " + ("open" if is_open else "closed"))

    # ---------- Touching ----------

    def tap(self, what: What | Node, **where) -> Node:
        node = what if isinstance(what, Node) else self.see(what, **where)
        if not node.enabled:
            raise Failed(f"Can't be pressed: {node.text or node.desc}")
        if node.package == APP and (cover := self.is_free(node)):
            raise Failed(f"{node.text or node.desc or node.id!r} at {node.box} is under {cover}")
        x, y = node.center
        self.sh(f"input swipe {x} {y} {x} {y} 80")  # as long as a finger stays
        return node

    def scroll_to(self, what: What, *, up: bool = False, **where) -> Node:
        """Swipes until it is on the screen, whole and free."""
        last = None
        for _ in range(12):
            found = self.find(what, **where)
            if found and not self.is_free(found[0]):
                return found[0]
            if self.xml == last:
                break
            last = self.xml
            _, _, width, height = self.screen().children[0].box
            low, high = int(height * 0.60), int(height * 0.35)
            a, b = (high, low) if up else (low, high)
            self.sh(f"input swipe {width // 2} {a} {width // 2} {b} 600")
        raise Failed(f"Not found by scrolling: {what!r}")

    def keys(self, digits: str, pad: str = "keypad") -> None:
        """On one of the app's own number keypads."""
        self.see("Delete digit", within=pad)
        screen = _node(ET.fromstring(self.xml))
        for d in digits:
            # The lowest one: the amount above the keys can be a single digit too.
            self.tap(max(self.find(d, within=pad, on=screen), key=lambda n: n.box[1]))

    def write(self, text: str) -> None:
        """Into the field that has the focus."""
        self.keyboard()
        self.sh(f"input text {shlex.quote(text.replace(' ', '%s'))}")

    def back(self) -> None:
        self.sh("input keyevent KEYCODE_BACK")

    def home(self) -> None:
        self.sh("input keyevent KEYCODE_HOME")
        self.until(lambda: self.front() != APP, "The app is still in front")

    # ---------- The app ----------

    def front(self) -> str:
        found = re.search(r"mCurrentFocus=Window\{\S+ \S+ ([^/}\s]+)", self.sh("dumpsys window displays"))
        return found[1] if found else ""

    def pid(self) -> str:
        return self.sh(f"pidof {APP} || true")

    def open(self) -> None:
        """As its icon does."""
        self.sh(f"am start -W -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -n {APP}/app.budget.personal.MainActivity")

    def kill(self) -> None:
        """Android takes the memory of an app that is in the background. The app isn't told."""
        self.home()

        def is_dead() -> bool:
            self.sh(f"am kill {APP}")
            return not self.pid()

        self.until(is_dead, "Android doesn't close the app")

    def wipe(self) -> None:
        """As if it had just been installed."""
        self.sh(f"am force-stop {APP}")
        if self.sh(f"pm clear {APP}") != "Success":
            raise RuntimeError("The app's data can't be cleared")
        self.settle()

    def settle(self) -> None:
        """Until every app has heard what has just happened. A busy phone otherwise closes the app that was cleared after it has started."""
        self.sh("am wait-for-broadcast-barrier", timeout=300)

    # ---------- Pictures ----------

    def shot(self, name: str) -> None:
        """The screen as it is, and what uiautomator last read of it."""
        self.shots += 1
        path = self.out / f"{self.shots:02d}-{name}.png"
        path.write_bytes(self.adb("exec-out", "screencap", "-p"))
        path.with_suffix(".xml").write_text(self.xml)

    def colour(self, x: int, y: int) -> tuple[int, int, int]:
        raw = self.adb("exec-out", "screencap")
        width, height, _, _ = struct.unpack("<4I", raw[:16])
        at = len(raw) - 4 * width * height + 4 * (y * width + x)
        return raw[at], raw[at + 1], raw[at + 2]
