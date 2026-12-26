"""Drives the phone (emulator) over adb. It sees what uiautomator sees, and touches only what a finger could reach."""

import re
import shlex
import struct
import subprocess
import time
import xml.etree.ElementTree as ET
from collections import Counter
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
    kind: str
    scrolls: bool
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


def window_at(dump: str, x: int, y: int) -> str:
    """The name of the window that gets a touch at this place, from `dumpsys input`: the first one in front that takes touches there.
    What the dump calls RecentQueue says nothing about that: it has every touch, whoever got it."""
    for name, config, region in re.findall(r"^ +\d+: name=(.*?), id=\d+, .*?inputConfig=([^,]*), .*?touchableRegion=(\S+), ", dump, re.M):
        if not re.search(r"NOT_TOUCHABLE|NOT_VISIBLE|\bSPY\b", config):
            for left, top, right, bottom in re.findall(r"\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]", region):
                if int(left) <= x < int(right) and int(top) <= y < int(bottom):
                    return name
    return "nothing"


def _node(e: ET.Element) -> Node:
    get = lambda name: e.get(name, "")
    return Node(
        text=get("text"),
        desc=get("content-desc"),
        id=get("resource-id").rsplit("/", 1)[-1],
        package=get("package"),
        kind=get("class").rsplit(".", 1)[-1],
        scrolls=get("scrollable") == "true",
        enabled=get("enabled") != "false",
        checked=get("checked") == "true",
        selected=get("selected") == "true",
        box=_box(get("bounds") or "[0,0][0,0]"),
        children=[_node(c) for c in e],
    )


class Phone:
    def __init__(self, out: Path, apk: Path):
        self.out, self.name, self.apk = out, out.name, apk
        self.shots = 0
        self.xml = ""
        self.wrong: list[str] = []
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

    def expect(self, is_so: object, says: str) -> None:
        """For how something looks: the journey goes on, and fails at its end."""
        if not is_so:
            print(f"WRONG  {self.name}: {says}", flush=True)
            self.wrong.append(says)
            self.shot("WRONG")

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
        if node.package == APP:
            self.reaches(node, x, y)
        self.sh(f"input swipe {x} {y} {x} {y} 80")  # as long as a finger stays
        return node

    def reaches(self, node: Node, x: int, y: int) -> None:
        """Another window over the one that was read, which may be invisible, would take the press: it says nothing about the app then."""
        # The app's, or the launcher's: a widget's views stand in that one, and have the app's name all the same.
        window = _node(ET.fromstring(self.xml)).children[0].package
        taker = ""

        def is_clear() -> bool:
            nonlocal taker
            taker = window_at(self.sh("dumpsys input"), x, y)
            return window in taker

        try:
            self.until(is_clear, "", seconds=5)  # a window that is just closing
        except Failed:
            raise Failed(f"A press on {node.text or node.desc or node.id!r} at {x}, {y} would go to another window: {taker!r}") from None

    def scroll_to(self, what: What, **where) -> Node:
        """Swipes up in the largest list, until it is on the screen, whole and free."""
        last = None
        while True:
            root = self.screen()
            is_end, last = self.xml == last, self.xml
            lists = [n for n in root.all() if n.scrolls and n.box[3] - n.box[1] > n.box[2] / 4]
            area = max(lists, key=lambda n: (n.box[2] - n.box[0]) * (n.box[3] - n.box[1])).box if lists else root.children[0].box
            found = self.find(what, on=root, **where)
            if found and (is_end or found[0].box[3] < area[3]) and not self.is_free(found[0]):
                return found[0]
            if is_end:
                raise Failed(f"Not found by scrolling: {what!r}")
            # At the edge: a swipe that begins in a text field may not move the list.
            x, height = area[0] + 20, area[3] - area[1]
            self.sh(f"input swipe {x} {area[1] + height * 3 // 4} {x} {area[1] + height // 4} 600")

    def scroll_back(self) -> None:
        """Back to the top of the largest list, at its edge."""
        last = None
        while True:
            lists = [n for n in self.screen().all() if n.scrolls]
            if self.xml == last or not lists:
                return
            last = self.xml
            left, top, _, bottom = max(lists, key=lambda n: (n.box[2] - n.box[0]) * (n.box[3] - n.box[1])).box
            self.sh(f"input swipe {left + 20} {top + (bottom - top) // 4} {left + 20} {bottom - (bottom - top) // 4} 600")

    def drag(self, name: str, by: int) -> None:
        """A finger that starts on a text field moves the form, `by` pixels down (negative: up)."""
        before = next(n for n in self.find(name) if n.kind == "EditText")
        x, y = before.center
        self.sh(f"input swipe {x} {y} {x} {y + by} 600")
        after = [n for n in self.find(name) if n.kind == "EditText"]
        # Out of sight is moved as well. Android starts to scroll only after some way.
        self.expect(not after or abs(after[0].box[1] - before.box[1]) > abs(by) / 3, f"A swipe that starts on {name!r} doesn't scroll")

    def field(self, name: str) -> None:
        """Puts the finger into a text field, and waits for the keyboard."""
        fields = lambda: [n for n in self.find(name) if n.kind == "EditText"]
        self.tap(self.until(fields, f"No field {name!r}")[0])
        self.keyboard()

    def keys(self, digits: str, pad: str = "keypad") -> None:
        """On one of the app's own number keypads."""
        self.see("Delete digit", within=pad)
        screen = _node(ET.fromstring(self.xml))
        for d in digits:
            # The lowest one: the amount above the keys can be a single digit too.
            self.tap(max(self.find(d, within=pad, on=screen), key=lambda n: n.box[1]))

    def write(self, text: str, at_end: bool = False) -> None:
        """Into the field that has the focus. `at_end`: behind what is there; the finger can have put the cursor anywhere."""
        if at_end:
            self.sh("input keyevent KEYCODE_MOVE_END")
        self.sh(f"input text {shlex.quote(text.replace(' ', '%s'))}")

    def back(self) -> None:
        self.sh("input keyevent KEYCODE_BACK")

    def home(self) -> None:
        self.sh("input keyevent KEYCODE_HOME")
        self.left()

    def left(self) -> None:
        """Between two windows none is in front: that isn't enough."""
        self.until(lambda: self.front() not in ("", APP), "The app is still in front")

    # ---------- The app ----------

    def front(self) -> str:
        found = re.search(r"mCurrentFocus=Window\{\S+ \S+ ([^/}\s]+)", self.sh("dumpsys window displays"))
        return found[1] if found else ""

    def pid(self) -> str:
        return self.sh(f"pidof {APP} || true")

    def open(self, waits: bool = True) -> None:
        """As its icon does. `waits`: until the start screen is over."""
        self.sh(f"am start {'-W ' if waits else ''}-a android.intent.action.MAIN -c android.intent.category.LAUNCHER -n {APP}/app.budget.personal.MainActivity")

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

    def pixels(self):
        """The screen as a function that gives the colour of a place."""
        raw = self.adb("exec-out", "screencap")
        width, height, _, _ = struct.unpack("<4I", raw[:16])
        start = len(raw) - 4 * width * height
        return lambda x, y: tuple(raw[start + 4 * (y * width + x) :][:3])

    def colour(self, x: int, y: int) -> tuple[int, int, int]:
        return self.pixels()(x, y)

    def reads_whole(self, node: Node, box: Box | None = None, is_full: bool = False) -> None:
        """Its text has no line break within a word, and doesn't start or end in dots. uiautomator gives the text as the app set it, so the
        picture decides. `is_full`: the box is of a fixed height, which could cut a line."""
        for fault in faults(self.pixels(), box or node.box, node.text, is_full):
            self.expect(False, f"{' '.join(node.text.split())!r} {fault}")


def faults(at, box: Box, name: str, is_full: bool = False) -> list[str]:
    """What is wrong with how this text looks. `at` gives the colour of a place."""
    left, top, right, bottom = box
    colours = {(x, y): at(x, y) for x in range(left, right) for y in range(top, bottom)}
    ground = Counter(colours.values()).most_common(1)[0][0]
    ink = [place for place, c in colours.items() if sum(abs(a - b) for a, b in zip(c, ground)) > 200]
    if not ink:
        return ["can't be seen"]
    found = []
    rows = sorted({y for _, y in ink})
    if is_full and (rows[0] <= top + 1 or rows[-1] >= bottom - 2):
        found.append("is cut at its upper or lower edge")
    # Android leaves out a line that has no room.
    if "\n" in name and not (rows[0] < top + (bottom - top) * 0.4 and rows[-1] > top + (bottom - top) * 0.6):
        found.append("doesn't show both of its lines")
    if re.search("[\u0600-\u06ff]", name):
        return found + ["ends in dots"] * ("…" in name)  # its letters have dots of their own, at any height
    # The dot of an i is nearer to its stem than one line is to the next.
    lines = 1 + sum(b - a > 6 for a, b in zip(rows, rows[1:]))
    if lines > len(name.split()):
        found.append(f"is broken into {lines} lines")
    columns = sorted({x for x, _ in ink})
    line = (rows[-1] - rows[0]) / lines
    last = next((b for a, b in zip(columns[-2::-1], columns[:0:-1]) if b - a > 1), columns[0])
    end = [y for x, y in ink if x >= last]
    if "…" in name or max(end) - min(end) < line / 4:
        found.append("ends in dots")
    first = next((a for a, b in zip(columns, columns[1:]) if b - a > 1), columns[-1])
    start = [y for x, y in ink if x <= first]
    # At the foot of a line; a minus is higher.
    if max(start) - min(start) < line / 4 and any(0 <= foot - max(start) < line / 3 for foot in _feet(rows)):
        found.append("starts with dots")
    return found


def _feet(rows: list[int]) -> list[int]:
    """The last row of each line."""
    return [a for a, b in zip(rows, rows[1:]) if b - a > 6] + rows[-1:]
