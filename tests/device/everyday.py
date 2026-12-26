"""Days of ordinary use: money that moves in every way the app has, and a bill that comes round."""

import re
import time
from datetime import date, timedelta

from chaos import adds_up
from phone import APP, Failed, Phone
from steps import (
    ACCOUNT,
    START,
    collect,
    enter_split,
    equal,
    is_orange,
    make_budget,
    money,
    new_payment,
    payments,
    pick_category,
    push_receipt,
    tab,
)

OFFER_MS = "accessibility_interactive_ui_timeout_ms"  # Android's "Time to take action", which the app goes by


def everyday(p: Phone) -> None:
    """A transfer with a fee, dinars to dollars, a loan and its return, a favourite, an edit and a delete; then the amounts everywhere, and two deletions undone."""
    make_budget(p)

    p.tap("Add transaction")
    p.tap("Transfer")
    p.see("Save transfer")
    p.keys("100000")
    p.tap("Cash · home", within="to-accounts")
    p.tap(p.scroll_to("Fee, None"))
    p.keys("1000")
    p.see("Fee, 1,000")
    note(p, "For the week")
    p.shot("transfer")
    p.tap("Save transfer")
    p.see("Add transaction")

    p.tap("Add transaction")
    p.tap("Transfer")
    p.keys("131000")
    p.tap(sideways(p, "USD cash", "to-accounts"))
    p.tap(p.scroll_to("You received, None"))
    p.keys("100")
    p.see("You received, $100.00")
    p.see(re.compile("Rate 1 USD = 1,310 IQD"))
    note(p, "Dollars")
    p.shot("exchange")
    p.tap("Save transfer")
    p.see("Add transaction")

    p.tap("Add transaction")
    p.tap("Loan")
    p.see("Save loan")
    # The account the money left: with that of the dollars the next amount would be in dollars.
    starts_with(p, "From")
    p.keys("50000")
    p.see("50,000", id="amount")
    p.tap("Add person")
    p.field("Name")
    p.write("Sara")
    p.shot("person")
    p.tap("Save", within="add-person-sheet")
    p.gone(id="add-person-sheet")
    p.keyboard(False)
    p.shot("lent")
    p.tap("Save loan")
    p.see("Add transaction")
    p.tap("Add transaction")
    p.tap("Loan")
    p.tap("Got paid back")
    starts_with(p, "To")
    p.keys("20000")
    p.see("20,000", id="amount")
    p.tap("Sara", within="people")
    note(p, "First part")
    p.shot("paid-back")
    p.tap("Save loan")
    p.see("Add transaction")

    p.tap("Add transaction")
    p.see("Save expense")
    starts_with(p, "From")
    p.keys("3000")
    p.see("3,000", id="amount")
    p.field("Payee")
    p.write("Taxi")
    p.back()
    p.keyboard(False)
    p.tap(p.scroll_to("Category, None"))
    pick_category(p, "Everyday", "Taxi & transport")
    p.scroll_to("Save as favourite")
    p.tap(next(n for n in p.find("Save as favourite") if n.kind == "Switch"))
    p.field("Name")
    p.write(" home", at_end=True)
    p.see("Taxi home")
    p.shot("favourite")
    p.tap("Save expense")
    p.see("Add transaction")
    p.tap("Add transaction")
    p.tap(re.compile("^Taxi home, 3,000"), within="favourites")
    p.see("3,000", id="amount")
    p.see(re.compile("^Category, Taxi & transport"))
    p.shot("filled-in")
    p.tap("Save expense")
    p.see("Add transaction")

    # 500,000 - 101,000 - 131,000 - 50,000 + 20,000 - 2 x 3,000
    left = START - 268_000
    equal("Rows", len(payments(p, left)), 6)
    p.shot("register")
    p.tap(re.compile("^Taxi, −3,000"))
    p.see("Save changes")
    p.keyboard(False)
    for _ in "3000":
        p.tap("Delete digit", within="keypad")
    p.keys("4500")
    p.field("Payee")
    p.write(" rank", at_end=True)
    p.shot("edited")
    p.tap("Save changes")
    p.see(re.compile("^Taxi rank, −4,500"))
    p.see(re.compile(money(left - 1_500)), id="register-balance")
    p.tap(re.compile("^Taxi, −3,000"))
    p.tap("Delete")
    p.see("Delete this transaction?")
    p.shot("question")
    p.tap("Cancel")
    p.see("Save changes")
    p.tap("Delete")
    p.tap("Delete transaction")
    left += 1_500
    p.see("Payment deleted")
    p.see("Undo")
    p.shot("deleted")
    p.see(re.compile(money(left)), id="register-balance")
    p.gone(re.compile("^Taxi, −3,000"))
    p.gone("Payment deleted")  # left alone it goes, and nothing comes back
    p.see(re.compile(money(left)), id="register-balance")
    p.never(re.compile("^Taxi, −3,000"))
    p.back()

    p.see(f"IQD {money(left + 231_000)}", within="accounts-total")
    for name, amount in ((ACCOUNT, money(left)), ("Cash · home", "100,000"), ("USD cash", "$100.00")):
        p.see(f"{name}, {amount}")
    p.shot("accounts")
    tab(p, "Plan")
    p.see(f"IQD {money(START)}", id="rta-amount")
    # From above to below, as they stand on Plan.
    for row in (f"Taxi & transport, available {money(-4_500)}", f"Bank fees, available {money(-1_000)}", "Lent to Sara, owes you 30,000"):
        p.scroll_back()
        p.scroll_to(row)
        p.shot("plan")

    # The driver is slower than a finger.
    p.sh(f"settings put secure {OFFER_MS} 60000")
    try:
        undone(p, re.compile("^For the week, −100,000"), left, 100_000)
        push_receipt(p)
        tab(p, "Plan")
        enter_split(p)
        p.tap(p.scroll_to("Receipt, Add a photo"))
        p.tap("Choose a photo")
        p.left()
        p.tap(re.compile("^Photo taken"))
        p.see("Photo", within="receipt", seconds=60)
        p.tap("Save expense")
        p.see("Add transaction")
        left -= 47_250
        split = re.compile("−47,250, balance .*has a photo")
        undone(p, split, left, 47_250)
    finally:
        p.sh(f"settings delete secure {OFFER_MS}")
    adds_up(p, 0)  # after a restart
    payments(p, left)
    p.tap(p.scroll_to(split))
    p.see("Save changes")
    p.scroll_to("Category, Split (2)")
    p.tap(p.scroll_to("Photo", within="receipt"))
    x, y = p.see(id="photo-viewer").center
    p.until(lambda: is_orange(p.colour(x, y)), "The photo of the payment that was brought back doesn't show")
    p.shot("photo-is-back")


def undone(p: Phone, row: re.Pattern[str], left: int, amount: int) -> None:
    """Deletes this payment of the first account, and takes the deletion back: every balance is as it was."""
    before = figures(p)
    p.tap(f"{ACCOUNT}, {money(left)}")
    p.tap(p.scroll_to(row))
    p.see("Save changes")
    p.tap("Delete")
    p.tap("Delete transaction")
    p.see("Payment deleted")
    p.gone(row)
    p.scroll_back()  # the list stays where it was, with the balance out of sight
    p.see(re.compile(re.escape(money(left + amount))), id="register-balance")
    p.shot("offered")
    p.tap("Undo")
    p.gone("Payment deleted")
    p.see(re.compile(re.escape(money(left))), id="register-balance")
    p.scroll_to(row)
    p.shot("brought-back")
    p.back()
    after = figures(p)
    if after != before:
        raise Failed(f"Not as before the deletion: {sorted(set(before) ^ set(after))}")


def figures(p: Phone, accounts_at_least: int = 3) -> list[str]:
    """Every amount on Plan and on Accounts, where it ends."""
    tab(p, "Plan")
    p.scroll_back()
    found = [f"Ready to Assign, {p.see(id='rta-amount').text}"] + collect(p, re.compile(r", (available|owes you|settled)"))
    tab(p, "Accounts")
    p.see("Total")
    p.scroll_back()
    total = [n.text for n in p.find(re.compile("^IQD "), within="accounts-total")]
    accounts = collect(p, re.compile(r"^[^,]+, −?\$?[\d,.]+$"))
    p.scroll_back()
    p.expect(len(found) > 10 and total and len(accounts) >= accounts_at_least, f"Too few figures to compare: {found + total + accounts}")
    return found + total + accounts


def starts_with(p: Phone, row: str) -> None:
    p.scroll_to(f"{row}, {ACCOUNT}")
    p.scroll_back()


def note(p: Phone, text: str) -> None:
    """With the phone's keyboard, which stays open."""
    p.scroll_back()
    p.field("Name / note")
    p.write(text)
    p.see(text)


def sideways(p: Phone, name: str, row: str):
    """Swipes a row of chips until the chip shows whole."""
    frame = p.see(id=row).box
    y = (frame[1] + frame[3]) // 2
    for _ in range(4):
        found = p.find(name, within=row)
        if found:
            return found[0]
        p.sh(f"input swipe {frame[2] - 40} {y} {frame[0] + 200} {y} 600")
    return p.see(name, within=row)


def bill(p: Phone) -> None:
    """A repeating bill: Android asks once, reminders come on the morning before and on its own, a tap on it opens the bill, and it is entered once."""
    make_budget(p)
    today = date.fromisoformat(p.sh("date +%F"))
    due = today + timedelta(days=2)
    try:
        new_payment(p, "25000")
        p.tap("Category, None")
        pick_category(p, "Bills", "Internet")
        p.tap(p.scroll_to("Pick a date"))
        if due.month != today.month:
            p.tap("Next month")
        p.tap(due.isoformat(), within="date-sheet")
        p.gone(id="date-sheet")
        p.tap(p.scroll_to("Repeat, Never"))
        p.tap("Every month")
        p.see(re.compile("^Allow .* to send you notifications"))
        p.shot("question")
        p.tap(re.compile("^Allow$"))
        p.scroll_to("Remind me")
        p.shot("form")
        p.tap("Save expense")
        p.scroll_to(re.compile(r"^Internet, IQD 25,000, .*Qi Card"))
        p.shot("coming-up")
        equal("Entered before its day", len(payments(p, START)), 0)
        p.back()
        p.see("Total")
        p.home()

        (p.out / "alarms.txt").write_text(p.sh(f"dumpsys alarm | grep -A 6 {APP}"))
        # The reminders are set for nine, but aren't exact: Android may take up to an hour to bring them.
        before = due - timedelta(days=1)
        for day, already in ((before, 0), (due, 1)):
            set_clock(p, moment(p, day, "08:50"))
            time.sleep(20)
            equal(f"Reminders before nine, {day}", reminders(p), already)
            set_clock(p, moment(p, day, "10:05"))
            p.until(lambda: reminders(p) == already + 1, f"No reminder on {day}", seconds=90)
        p.sh("cmd statusbar expand-notifications")
        p.see(re.compile("^Internet — IQD 25,000 tomorrow"))
        p.see(re.compile("^Internet — IQD 25,000 today"))
        p.shot("reminder")
        p.tap(re.compile("^Internet — IQD 25,000 today"))
        p.see("Schedule", seconds=60)
        p.see("25,000", id="amount")
        p.scroll_to("Delete schedule")
        p.shot("opened")
        # Entered by opening the app on its day, and the next one is a month later.
        p.gone("Next: Today")
        following = date(due.year + due.month // 12, due.month % 12 + 1, 1)
        end = (following + timedelta(days=31)).replace(day=1) - timedelta(days=1)
        following = min(following + timedelta(days=due.day - 1), end)
        p.see(f"Next: {following.day} {following:%b %Y}")
        p.back()
        p.see("Total")
        rows = payments(p, START - 25_000)
        equal("Entered", len(rows), 1)
        p.shot("register")
        p.kill()
        p.open()
        p.see("Add transaction", seconds=60)
        equal("Entered after a restart", len(payments(p, START - 25_000)), 1)
    finally:
        set_clock(p, int(time.time()))


def moment(p: Phone, day: date, time_of_day: str) -> int:
    """In the phone's own time zone, in seconds."""
    return int(p.sh(f"date -d '{day.isoformat()} {time_of_day}:00' +%s"))


def set_clock(p: Phone, seconds: int) -> None:
    p.sh("settings put global auto_time 0")
    p.sh(f"cmd alarm set-time {seconds}000")
    if abs(int(p.sh("date +%s")) - seconds) > 5:
        raise RuntimeError("The phone's clock can't be moved")


def reminders(p: Phone) -> int:
    """The app's notifications that Android shows now."""
    return len(re.findall(rf"NotificationRecord\(\S+ pkg={re.escape(APP)} ", p.sh("dumpsys notification --noredact")))
