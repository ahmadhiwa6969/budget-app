"""Many payments at once: 500 that were imported, and a few of every other kind."""

import re
import time
from pathlib import Path

from chaos import adds_up
from everyday import OFFER_MS, figures
from phone import APP, Failed, Node, Phone
from steps import START, enter_split, equal, make_budget, money, tab

FILE = "many.csv"
SPENT = sum(range(1, 501)) * 1_000
LUNCHES = sum(i + 1 for i in range(500) if i % 5 >= 3) * 1_000
ROW = re.compile("^(Ride|Lunch) ")
# Seconds for an action on 500 rows. The shared emulator needed 0.5 to 2.1 in three runs, so this is no accident, and somebody would wait.
LIMIT = 5


def csv() -> str:
    """300 rides and 200 lunches."""
    lines = ['"Id";"Date";"Category";"Amount";"Currency";"Note";"Wallet";"With"']
    for i in range(500):
        name, category = ("Ride", "Taxi") if i % 5 < 3 else ("Lunch", "Food & Beverage")
        lines.append(f'{i + 1};"{i % 28 + 1:02d}/{i % 12 + 1:02d}/2025";"{category}";"-{i + 1}.000";"IQD";"{name} {i + 1}";"Cash";""')
    return "\n".join(lines) + "\n"


def many(p: Phone) -> None:
    """A long press, scrolling while choosing, Select all under a search, a new category, deletions and what undoes them; every balance is compared."""
    make_budget(p)
    enter_split(p)
    p.tap("Save expense")
    p.see("Add transaction")
    p.tap("Add transaction")
    p.tap("Transfer")
    p.see("Save transfer")
    p.keys("100000")
    p.tap("Cash · home", within="to-accounts")
    p.tap("Save transfer")
    p.see("Add transaction")
    imported(p)
    before = figures(p)
    times: list[str] = []
    p.sh(f"settings put secure {OFFER_MS} 60000")  # the driver is slower than a finger
    try:
        p.tap(f"Cash, {money(-SPENT)}")
        chosen_by_hand(p)

        # All 500, deleted and brought back.
        p.tap("Select all")
        p.see("500 selected")
        act(p, "Delete")
        p.see("Delete 500 payments?")
        p.see(f"Total: IQD {money(-SPENT)}")
        p.shot("question")
        times.append(timed(p, "delete 500", lambda: p.tap("Delete 500 payments"), "500 payments deleted"))
        p.see("No transactions.")
        p.see("0", id="register-balance")
        p.shot("deleted")
        times.append(timed(p, "bring 500 back", lambda: p.tap("Undo"), None))
        p.see(money(-SPENT), id="register-balance")
        p.see(ROW)

        # A category for all 500, and back.
        p.tap("Select")
        p.tap("Select all")
        act(p, "Category")
        p.see("Category for 500 payments")
        p.shot("picker")
        p.tap("Everyday", within="category-list")
        times.append(timed(p, "change 500", lambda: p.tap("Groceries", within="category-list"), "500 payments changed"))
        p.shot("changed")
        times.append(timed(p, "change 500 back", lambda: p.tap("Undo"), None))

        # Under a search: only what it shows.
        p.field("Search transactions")
        p.write("Lunch")
        p.back()
        p.keyboard(False)
        p.gone(re.compile("^Ride "))
        p.tap("Select")
        p.tap("Select all")
        p.see("200 selected")
        p.shot("filtered")
        p.back()  # the phone's Back ends choosing, and not more
        p.gone("200 selected")
        p.see(id="register-balance")
        p.tap("Select")
        p.tap("Select all")
        act(p, "Delete")
        p.see(f"Total: IQD {money(-LUNCHES)}")
        p.tap("Delete 200 payments")
        p.see("200 payments deleted")
        p.scroll_back()
        p.see(money(LUNCHES - SPENT), id="register-balance")
        p.tap("Undo")
        p.gone(id="undo-bar")
        p.see(money(-SPENT), id="register-balance")
        p.back()
        same(p, before, "Undone in the register")

        # Everything there is, over all accounts: the split and the transfer too, but not the starting balance.
        p.tap("Search transactions")
        p.keyboard()
        p.back()
        p.keyboard(False)
        p.tap("Select")
        p.tap("Select all")
        p.see("503 selected")
        act(p, "Category")
        p.see("1 transfer stays: it has no category.")
        p.see("1 split payment stays: each part has its own category.")
        p.shot("what-stays")
        p.back()
        p.gone(id="category-picker")
        act(p, "Delete")
        p.see("Delete 502 payments?")
        p.see("1 transfer of IQD 100,000 goes from both accounts.")
        p.see("1 automatic adjustment stays.")
        p.shot("everything")
        p.tap("Delete 502 payments")
        p.see("502 payments deleted")
        p.back()
        p.see(f"IQD {money(START)}", within="accounts-total")
        p.see("Cash · home, 0")
        p.shot("nothing-left")
        p.tap("Undo")
        p.gone(id="undo-bar")
        same(p, before, "Undone over all accounts")
    finally:
        p.sh(f"settings delete secure {OFFER_MS}")
        (p.out / "times.txt").write_text("\n".join(times) + "\n")
        print("TIMES ", "; ".join(times), flush=True)
    adds_up(p, 0)  # after a restart
    same(p, before, "After a restart")


def imported(p: Phone) -> None:
    here = Path(p.out / FILE)
    here.write_text(csv())
    p.adb("push", str(here), f"/sdcard/Download/{FILE}")
    p.sh("content call --method scan_volume --uri content://media --arg external_primary")
    tab(p, "More")
    p.tap(p.scroll_to(re.compile("^Import from Money Lover")))
    p.tap("Choose a Money Lover CSV")
    p.until(lambda: p.front() != APP, "Android's file list doesn't open")
    p.see(re.compile("^Show roots$|^" + re.escape(FILE)))
    p.tap(re.compile("^" + re.escape(FILE)))
    p.see("500 rows read · 500 to import", seconds=60)
    p.tap(p.scroll_to("Continue"))
    p.see("Wallets")
    p.tap(p.scroll_to("Continue"))
    p.see("Categories")
    p.tap(p.scroll_to("Import 500 transactions"))
    p.see(re.compile("^Imported 500 transactions"), seconds=120)
    p.tap(p.scroll_to("Done"))


def chosen_by_hand(p: Phone) -> None:
    """A long press starts with its row; marks outlast scrolling, and TalkBack is told of them."""
    p.see(ROW)
    first = rows(p)[0]
    if first.checked:
        raise Failed("A row is chosen before anything was")
    x, y = first.center
    p.sh(f"input swipe {x} {y} {x} {y} 900")
    p.see("1 selected")
    # uiautomator reads what TalkBack does.
    row = p.see(first.desc)
    equal("The row that was held", (row.kind, row.checked), ("CheckBox", True))
    p.shot("held")
    other = rows(p)[1]
    p.never("Mark uncleared")
    p.tap(other)
    p.see("2 selected")
    top = p.see("Close selection").box[3]
    for _ in range(3):
        p.sh(f"input swipe 40 {top + 900} 40 {top + 100} 300")
    p.gone(first.desc)
    far = rows(p)[1]
    if far.checked:
        raise Failed(f"Nobody chose {far.desc}")
    p.tap(far)
    p.see("3 selected")
    p.shot("scrolled")
    p.scroll_back()
    equal("The first row after scrolling", p.see(first.desc).checked, True)
    equal("The second", p.see(other.desc).checked, True)


def rows(p: Phone) -> list[Node]:
    """Not the texts in them, which have the same name."""
    return [n for n in p.find(ROW) if n.desc]


def act(p: Phone, name: str) -> None:
    p.tap(name, within="choice-bar")


def same(p: Phone, before: list[str], when: str) -> None:
    after = figures(p)
    if after != before:
        raise Failed(f"{when}: not as before: {sorted(set(before) ^ set(after))}")


def timed(p: Phone, what: str, start, text: str | None) -> str:
    """How long until the undo's bar is there (`text`), or gone (None), by pictures one after the other. Never less than it took.
    Longer than LIMIT fails."""
    bar = None if text else p.see(id="undo-bar").box
    start()
    began = time.monotonic()
    frames = []
    while time.monotonic() - began < LIMIT + 2:
        at = p.pixels()
        frames.append((time.monotonic() - began, at))
    if text:
        p.see(text)
        bar = p.see(id="undo-bar").box
    else:
        p.gone(id="undo-bar")
    # Its left edge has no text.
    x, y = bar[0] + 15, (bar[1] + bar[3]) // 2
    last = p.colour(x, y)
    took = next((t for i, (t, _) in enumerate(frames) if all(at(x, y) == last for _, at in frames[i:])), None)
    if took is None or took > LIMIT:
        raise Failed(f"{what} took {f'{took:.1f} s' if took else 'longer than was watched'}, and {LIMIT} s is too long")
    return f"{what}: {took:.1f} s at most"
