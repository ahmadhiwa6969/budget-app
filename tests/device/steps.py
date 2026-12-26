"""Steps that several journeys share. The names and amounts are those of an invented budget."""

import re
from pathlib import Path

from phone import APP, Failed, Phone

HERE = Path(__file__).parent
ACCOUNT = "Qi Card"  # the first of the suggested ones, so a payment starts with it
START = 500_000
DATABASE = f"/data/data/{APP}/files/SQLite/budget.db"


def money(amount: int) -> str:
    """As the app writes it."""
    return f"{'−' if amount < 0 else ''}{abs(amount):,}"


def equal(what: str, got, wanted) -> None:
    if got != wanted:
        raise Failed(f"{what}: {got!r}, not {wanted!r}")


def make_budget(p: Phone, shots: bool = False) -> None:
    """The first start: a budget with 500,000 dinars on one account. The phone is offline."""
    shot = p.shot if shots else lambda name: None
    p.wipe()
    p.open(waits=not shots)
    if shots:
        p.until(lambda: p.front() in ("Splash", APP), "The app doesn't start")
        p.shot("start-screen")
    p.see("Welcome", seconds=60)
    shot("welcome")
    p.tap("Continue")
    step = p.see("Step 2 of 6").box
    p.field("Budget name")
    p.write("Test home")
    p.see("Test home")
    shot("name")
    # Not cut off by the status bar. It may go altogether while typing.
    p.expect(all(n.box[3] - n.box[1] >= step[3] - step[1] for n in p.find("Step 2 of 6")), "The keyboard cuts 'Step 2 of 6' in half")
    p.tap("Continue")  # above the keyboard
    p.tap(re.compile(f"^{ACCOUNT}$"))
    p.see("Balance today")
    p.keys(str(START), pad="sheet")
    p.see(money(START), within="sheet")
    shot("account")
    p.tap("Save account")
    p.gone("Save account")
    p.see(money(START))
    p.tap("Continue")
    p.see("Categories")
    shot("categories")
    p.tap("Continue")
    p.see("Dollar rate")
    p.see(re.compile("Couldn't load the live rate"), seconds=60)
    p.field("USD rate")
    p.write("1310")
    shot("rate")
    p.tap("Finish")
    p.see("You're all set", seconds=60)
    p.tap("Start budgeting")
    p.see(f"IQD {money(START)}", id="rta-amount")
    shot("plan")


def collect(p: Phone, what: re.Pattern[str]) -> list[str]:
    """All that is called so in the largest list, from where it stands to its end."""
    found: list[str] = []
    last = None
    while True:
        root = p.screen()
        found += [n.desc for n in p.find(what, on=root) if n.desc and n.desc not in found]
        lists = [n for n in root.all() if n.scrolls and n.box[3] - n.box[1] > n.box[2] / 4]
        if p.xml == last or not lists:
            return found
        last = p.xml
        left, top, _, bottom = max(lists, key=lambda n: (n.box[2] - n.box[0]) * (n.box[3] - n.box[1])).box
        p.sh(f"input swipe {left + 20} {top + (bottom - top) * 3 // 4} {left + 20} {top + (bottom - top) // 4} 600")


def tab(p: Phone, name: str) -> None:
    p.see(name)
    p.tap(max(p.find(name), key=lambda n: n.box[1]))


def new_payment(p: Phone, digits: str) -> None:
    p.tap("Add transaction")
    p.see("Save expense")
    p.keys(digits)
    p.see(money(int(digits)), id="amount")


def pick_category(p: Phone, group: str, name: str) -> None:
    p.tap(group, within="category-list")
    p.tap(name, within="category-list")


def enter_split(p: Phone) -> None:
    """47,250 over two categories, the second with Rest; not saved yet."""
    new_payment(p, "47250")
    p.tap(p.scroll_to("Split"))
    p.see("Total 47,250", within="split-editor")
    p.keys("12250", pad="split-keypad")
    p.tap(re.compile("^Part 1 category"))
    pick_category(p, "Everyday", "Groceries")
    p.see("Part 1, Groceries, 12,250")
    p.shot("one-part")
    p.tap(re.compile("^Part 2 category"))
    pick_category(p, "Everyday", "Household")
    p.tap("Rest · 35,000")
    p.see("Part 2, Household, 35,000")
    p.see("All split", id="split-state")
    p.keyboard(False)
    p.shot("split")
    p.tap("Done")
    p.see("Category, Split (2)")


def push_receipt(p: Phone) -> None:
    """Puts an orange receipt among the phone's photos."""
    p.sh("mkdir -p /sdcard/Pictures")
    p.adb("push", str(HERE / "receipt.jpg"), "/sdcard/Pictures/receipt.jpg")
    p.sh("content call --method scan_volume --uri content://media --arg external_primary")


def is_orange(rgb: tuple[int, int, int]) -> bool:
    red, green, blue = rgb
    return red > 220 and 110 < green < 170 and blue < 60


def payments(p: Phone, balance: int) -> list[str]:
    """What the account's register lists, once it shows this balance."""
    tab(p, "Accounts")
    p.tap(f"{ACCOUNT}, {money(balance)}")
    p.see(re.compile(re.escape(money(balance))), id="register-balance")
    first, spent = re.compile(f"^Starting balance.*, {money(START)}, "), re.compile(r", −[\d,]+, balance")
    p.see(spent) if balance != START else p.see(first)
    rows = [n.desc for n in p.find(spent)]
    if not p.find(first):
        p.scroll_to(first)
        rows += [n.desc for n in p.find(spent) if n.desc not in rows]
        p.scroll_back()
    return rows


def names(rows: list[str]) -> list[str]:
    """`Corner shop, −7,000` of each row."""
    return [r.split(", balance")[0] for r in rows]


def leave_register(p: Phone) -> None:
    # Back in front the app covers itself until it knows whether to lock; until then Back does nothing.
    p.see(id="register-balance")
    p.back()
    p.see("Total")
    tab(p, "Plan")


def place_widget(p: Phone, name: str, shows: str | None = None, shots: bool = False) -> None:
    """From the launcher's list, onto the home screen. The app is not in front, and a free place is where the finger rests.
    `shows`: the account to choose, for a widget that asks."""
    shot = p.shot if shots else lambda name: None
    _, _, width, height = p.screen().children[0].box
    x, y = width // 2, int(height * 0.45)
    p.sh(f"input swipe {x} {y} {x} {y} 1500")
    shot("launcher")
    p.tap("Widgets")
    shot("widgets")
    p.tap(p.scroll_to("Budget"))
    shot("budget-widgets")
    p.tap(p.scroll_to(re.compile(name)))
    shot("chosen")
    p.tap(re.compile("^Add$|^Add to home screen$", re.I))
    if shows:
        p.see("Show on widget")
        p.shot("account-chooser")
        p.tap(shows)
        p.until(lambda: p.front() != APP, "The account chooser stays open")
    # No press on Home: the launcher goes to the widget's page by itself, and Home at that moment sends it back to the first one.
    p.left()


def chips(p: Phone) -> None:
    """The names on the widget's chips can be read."""
    screen = p.screen()
    shown = {n.id[-1]: n for n in p.find(on=screen) if re.fullmatch(r"qa_chip_\d", n.id)}
    dots = {n.id[-1]: n for n in p.find(on=screen) if re.fullmatch(r"qa_dot_\d", n.id)}
    p.expect("Generator" in [n.text for n in shown.values()], f"No 'Generator' among {[n.text for n in shown.values()]}")
    for i, chip in shown.items():
        _, top, right, bottom = chip.box
        p.reads_whole(chip, (dots[i].box[2], top, right, bottom), is_full=True)


def labels(p: Phone, *names: str) -> None:
    """The app's own tabs, by their texts."""
    for name in names:
        p.reads_whole(next(n for n in p.find(name) if n.kind == "TextView"))


def choose_and_ask(p: Phone, row: re.Pattern[str], question: str) -> None:
    """In a register: one payment is chosen, and what both actions show can be read. Changes nothing."""
    x, y = p.scroll_to(row).center
    p.sh(f"input swipe {x} {y} {x} {y} 900")
    p.see("1 selected")
    p.shot("choosing")
    labels(p, "Select all", "Category", "Delete")
    p.tap("Category", within="choice-bar")
    asked = re.compile("^Category for 1 payment$|^Nothing to change$")  # a split has none of its own
    p.see(asked)
    p.shot("choosing-category")
    p.back()
    p.gone(asked)
    p.tap("Delete", within="choice-bar")
    p.see(question)
    p.shot("choosing-delete")
    p.scroll_to("Cancel")
    p.tap("Cancel")
    p.gone(question)
    p.back()
    p.gone("1 selected")
