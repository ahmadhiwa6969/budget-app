"""Money given to categories, and taken back: each action on the Plan, a deleted category, and their undo."""

import re

from everyday import OFFER_MS, figures
from phone import Failed, Phone
from steps import DATABASE, collect, enter_split, make_budget, new_payment, pick_category, tab

ROW = re.compile(r", (available|owes you|settled)")
# What a category is part of, as the app keeps it. A row that assigns nothing is as good as none.
ROWS = (
    "select id, name, group_id, sort, hidden, icon, color, target from categories where not deleted order by id",
    "select id, category_id, amount, amount_iqd, kind, payee_id, cleared, approved, category_source from transactions where not deleted order by id",
    "select id, transaction_id, category_id, amount from subtransactions where not deleted order by id",
    "select id, name, default_category_id from payees where not deleted order by id",
    "select category_id, month, amount_iqd from assignments where not deleted and amount_iqd != 0 order by 1, 2",
)
# To the end of the Plan and back takes the driver about a minute, on a slow day a little more.
LONG_MS = 120_000


def plan(p: Phone) -> None:
    """Assign, move, cover and auto-assign, and a category with payments, a part of a split and a target deleted: each undone, every amount as before."""
    make_budget(p)
    p.sh(f"settings put secure {OFFER_MS} {LONG_MS}")  # the driver is slower than a finger
    try:
        enter_split(p)  # Groceries 12,250 and Household 35,000
        p.tap("Save expense")
        p.see("Add transaction")
        new_payment(p, "4500")
        p.field("Payee")
        p.write("Corner shop")
        p.back()
        p.keyboard(False)
        p.tap(p.scroll_to("Category, None"))
        pick_category(p, "Everyday", "Groceries")
        p.tap("Save expense")
        p.see("Add transaction")
        target(p, "Groceries", "100000")
        start = everything(p)

        assign(p, "Groceries", "50000")
        offers(p, "IQD 50,000 assigned to Groceries")
        p.scroll_to("Groceries, available 33,250")
        p.shot("assigned")
        last_row(p)
        undo(p, start)

        # The keys of the next sheet are free while the bar is there.
        assign(p, "Groceries", "80000")
        offers(p, "IQD 80,000 assigned to Groceries")
        p.scroll_back()
        p.tap(p.scroll_to(re.compile("^Rent, available")))
        p.keys("1234567890", pad="assign-sheet")
        p.see("IQD 1,234,567,890", within="assign-sheet")
        p.shot("sheet")
        p.back()
        p.gone(id="assign-sheet")
        p.until(lambda: not p.find(id="undo-bar"), "The bar stays", seconds=LONG_MS / 1000 + 30)
        assigned = everything(p)

        p.tap(p.scroll_to("Groceries, available 63,250"))
        p.tap("Move money")
        p.tap("To Rent")
        p.shot("move-sheet")
        p.tap("Confirm")
        offers(p, "IQD 63,250 moved from Groceries to Rent")
        p.shot("moved")
        undo(p, assigned)

        p.tap(p.scroll_to("Household, available −35,000"))
        p.tap("Cover overspending")
        p.tap("From Groceries")
        p.tap("Confirm")
        offers(p, "IQD 35,000 moved from Groceries to Household")
        undo(p, assigned)

        p.tap("Assign")
        p.shot("auto-sheet")
        p.tap("Underfunded, 20,000")
        offers(p, "IQD 20,000 assigned to 1 category")
        p.shot("auto")
        undo(p, assigned)

        # In the next month, and undone from this one.
        p.tap("Next month")
        p.see("Underfunded 1")
        p.tap("Assign")
        p.tap(re.compile("^Assigned last month, 80,000"))
        p.see(re.compile(r"^IQD 80,000 assigned to 1 category in \w+ \d{4}$"))
        p.shot("next-month")
        p.tap("Previous month")
        p.see(re.compile(r"^IQD 80,000 assigned to 1 category in \w+ \d{4}$"))
        undo(p, assigned)

        delete(p, "Groceries", "Household")
        offers(p, "Category Groceries deleted")
        p.shot("deleted")
        p.see("Everyday")
        p.never("Edit Groceries")
        p.back()
        p.see("Add transaction")
        p.scroll_back()
        p.scroll_to("Household, available 28,250")  # 80,000 - 12,250 - 4,500 - 35,000
        p.shot("without-it")
        undo(p, assigned)
        p.scroll_to("Groceries, available 63,250")
        p.shot("back")
        p.kill()
        p.open()
        p.see("Add transaction", seconds=60)
        same(assigned, everything(p))
    finally:
        p.sh(f"settings delete secure {OFFER_MS}")


def everything(p: Phone) -> list[str]:
    """Every amount on Plan and on Accounts, and the rows behind them. Ends on Plan, at its top."""
    found = figures(p, accounts_at_least=1)
    tab(p, "Plan")
    p.see("Add transaction")
    p.scroll_back()
    p.see(id="rta-amount")
    return found + p.sh(f"""sqlite3 {DATABASE} "{'; '.join(ROWS)}" """).split("\n")


def same(before: list[str], after: list[str]) -> None:
    if after != before:
        raise Failed(f"Not as before: {sorted(set(before) ^ set(after))}")


def undo(p: Phone, before: list[str]) -> None:
    p.tap("Undo")
    p.gone(id="undo-bar")
    same(before, everything(p))


def offers(p: Phone, words: str) -> None:
    p.see(words, within="undo-bar")
    p.see("Undo")


def assign(p: Phone, category: str, digits: str) -> None:
    """To one that has nothing yet."""
    p.tap(p.scroll_to(re.compile(f"^{re.escape(category)}, available")))
    p.keys(digits, pad="assign-sheet")
    p.tap("Assign", within="assign-sheet")
    p.gone(id="assign-sheet")


def last_row(p: Phone) -> None:
    """At the end of the Plan the bar doesn't lie on its last row."""
    collect(p, ROW)
    row = max(p.find(ROW), key=lambda n: n.box[3])
    bar = p.see(id="undo-bar").box
    p.shot("last-row")
    p.expect(row.box[3] <= bar[1], f"The bar at {bar} covers the last row, {row.desc!r} at {row.box}")
    p.scroll_back()


def open_category(p: Phone, name: str) -> None:
    p.scroll_back()
    p.tap("Edit plan")
    p.tap(p.scroll_to(f"Edit {name}"))
    p.see("Edit category")


def target(p: Phone, category: str, digits: str) -> None:
    open_category(p, category)
    p.scroll_to("Save target")
    for d in digits:
        p.tap(d)
    p.see(f"IQD {int(digits):,}")
    p.shot("target")
    p.tap("Save target")
    p.see("Remove target")
    p.back()
    p.see("Categories")
    p.back()
    p.see("Add transaction")


def delete(p: Phone, category: str, replacement: str) -> None:
    open_category(p, category)
    p.tap(p.scroll_to("Delete category"))
    p.see("Move its transactions and assigned money to…")
    p.tap(p.scroll_to(replacement))
    p.shot("replacement")
    p.tap("Delete and move")
    p.see("Categories")


def offered_look(p: Phone, category: str, digits: str, words: str) -> None:
    """For another journey's look: an amount assigned, its bar above the last row, and taken back."""
    p.sh(f"settings put secure {OFFER_MS} {LONG_MS}")
    try:
        assign(p, category, digits)
        offers(p, words)
        p.shot("undo-assigned")
        last_row(p)
        p.tap("Undo")
        p.gone(id="undo-bar")
    finally:
        p.sh(f"settings delete secure {OFFER_MS}")
