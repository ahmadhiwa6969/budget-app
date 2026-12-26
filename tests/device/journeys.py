#!/usr/bin/env python3
"""What an owner does, on a real Android system: journeys.py <apk> <folder for the results> [journey ...]

Each journey starts with an app that was just installed, and ends at the first thing that isn't as expected (after a fault in how
something looks it goes on). All data is invented:
the results are public."""

import json
import re
import sys
import time
import traceback
from datetime import date
from pathlib import Path

from capture import capture
from chaos import chaos
from everyday import bill, everyday
from looks import looks
from many import many
from phone import APP, Failed, Phone
from plan import offered_look, plan
from steps import (
    ACCOUNT, START, chips, choose_and_ask, enter_split, equal, is_orange, labels, leave_register, make_budget, money, names, new_payment, payments, pick_category, place_widget,
    push_receipt, tab,
)
from update import update

PIN = "1357"


def first_start(p: Phone) -> None:
    """a. The first start, the four tabs, a payment with the app's keypad and one with the phone's keyboard."""
    make_budget(p, shots=True)
    tab(p, "Accounts")
    p.see(f"{ACCOUNT}, {money(START)}")
    p.shot("accounts")
    tab(p, "Reports")
    p.see(re.compile("^Forecast|^Spending"))
    p.shot("reports")
    tab(p, "More")
    p.scroll_to(re.compile("^Local only"))
    p.shot("more")
    tab(p, "Plan")

    new_payment(p, "12500")
    p.tap("Category, None")
    p.see("Everyday", within="category-list")
    p.shot("category")
    pick_category(p, "Everyday", "Groceries")
    p.see(re.compile("^Category, Groceries"))
    p.shot("keypad")
    p.tap("Save expense")
    p.scroll_to(f"Groceries, available {money(-12_500)}")
    p.shot("saved")

    new_payment(p, "7000")
    p.field("Payee")
    p.write("Corner shop")
    p.see("Corner shop")
    p.shot("keyboard")
    p.tap("Save expense")  # fails if the keyboard covers it
    p.see("Add transaction")
    p.keyboard(False)
    rows = payments(p, START - 19_500)
    p.shot("register")
    equal("Payments", names(rows), ["Corner shop, −7,000", "Groceries, −12,500"])
    p.tap(re.compile("^Corner shop, −7,000"))
    p.see("Save changes")
    p.shot("edit")


def split_with_rest(p: Phone) -> None:
    """b. 47,250 over two categories, the second with Rest."""
    make_budget(p)
    enter_split(p)
    p.shot("form")
    p.tap("Save expense")
    p.scroll_to(f"Groceries, available {money(-12_250)}")
    p.scroll_to(f"Household, available {money(-35_000)}")
    p.shot("plan")
    equal("Payments", len(payments(p, START - 47_250)), 1)
    p.shot("register")


def unfinished_payment(p: Phone) -> None:
    """c. Android closes the app during a payment: it is offered again, and saved once."""
    make_budget(p)
    new_payment(p, "47250")
    p.field("Payee")
    p.write("Corner shop")
    p.see("Corner shop")
    p.back()  # closes the keyboard
    p.keyboard(False)
    p.tap("Category, None")
    pick_category(p, "Everyday", "Groceries")
    p.see(re.compile("^Category, Groceries"))
    p.shot("typed")
    p.kill()
    p.open()
    p.see("Unfinished payment · 47,250", seconds=60)
    p.shot("offered")
    p.tap("Continue the unfinished payment")
    p.see("47,250", id="amount")
    p.see("Corner shop")
    p.see(re.compile("^Category, Groceries"))
    p.shot("continued")
    p.tap("Save expense")
    p.see("Add transaction")
    p.never(re.compile("Unfinished payment"))
    p.kill()
    p.open()
    p.see(f"IQD {money(START)}", id="rta-amount", seconds=60)
    p.never(re.compile("Unfinished payment"))
    p.shot("no-card")
    rows = payments(p, START - 47_250)
    p.shot("register")
    equal("Payments", names(rows), ["Corner shop, −47,250"])

    # One that is closed with X is given up, also when the app is closed after that.
    leave_register(p)
    new_payment(p, "3000")
    p.tap("Close")
    p.see("Add transaction")
    p.kill()
    p.open()
    p.see(f"IQD {money(START)}", id="rta-amount", seconds=60)
    p.never(re.compile("Unfinished payment"))


def photos(p: Phone) -> None:
    """d. A photo from the camera and one from Android's picker, on one payment."""
    push_receipt(p)
    make_budget(p)
    new_payment(p, "18000")
    p.tap(p.scroll_to("Receipt, Add a photo"))
    p.see("Take a photo")
    p.shot("source")
    p.tap("Take a photo")
    p.tap(re.compile("^While using the app$", re.I))
    take_picture(p)
    p.see("Photo", within="receipt", seconds=60)
    p.shot("camera-photo")
    p.tap("Add another photo")
    p.tap("Choose a photo")
    p.left()
    p.see(re.compile("^Photo taken"))
    p.shot("picker")
    p.tap(re.compile("^Photo taken"))
    p.see("Photo 2 of 2", within="receipt", seconds=60)
    p.shot("two-photos")
    p.tap("Save expense")
    p.see("Add transaction")

    p.kill()
    p.open()
    p.see("Add transaction", seconds=60)
    payments(p, START - 18_000)
    p.shot("register")
    p.tap(re.compile("−18,000, balance .*has a photo"))
    p.scroll_to("Photo 2 of 2", within="receipt")
    p.shot("after-restart")
    p.tap("Photo 2 of 2", within="receipt")
    picture = p.see(id="photo-viewer")
    p.shot("viewer")
    x, y = picture.center
    p.until(lambda: is_orange(p.colour(x, y)), "The viewer doesn't show the orange receipt")
    p.back()
    p.see("Save changes")


# What the finished app may ask for, all of it: a new name here should be a decision. No microphone, photos, files, place, or drawing over
# other apps. (WRITE_EXTERNAL_STORAGE counts up to Android 12 only: roadmap.)
PERMISSIONS = {
    *("android.permission." + name for name in """
        ACCESS_NETWORK_STATE CAMERA FOREGROUND_SERVICE INTERNET POST_NOTIFICATIONS READ_APP_BADGE RECEIVE_BOOT_COMPLETED USE_BIOMETRIC
        USE_FINGERPRINT VIBRATE WAKE_LOCK
    """.split()),
    f"{APP}.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION",  # the app's own, from AndroidX
    # From Google's libraries for push messages and for who installed the app.
    "com.google.android.c2dm.permission.RECEIVE",
    "com.google.android.finsky.permission.BIND_GET_INSTALL_REFERRER_SERVICE",
    # From expo-notifications: the number on the app's icon, in the way of each maker's launcher.
    *"""
        com.anddoes.launcher.permission.UPDATE_COUNT
        com.htc.launcher.permission.READ_SETTINGS com.htc.launcher.permission.UPDATE_SHORTCUT
        com.huawei.android.launcher.permission.CHANGE_BADGE com.huawei.android.launcher.permission.READ_SETTINGS
        com.huawei.android.launcher.permission.WRITE_SETTINGS
        com.majeur.launcher.permission.UPDATE_BADGE
        com.oppo.launcher.permission.READ_SETTINGS com.oppo.launcher.permission.WRITE_SETTINGS
        com.sec.android.provider.badge.permission.READ com.sec.android.provider.badge.permission.WRITE
        com.sonyericsson.home.permission.BROADCAST_BADGE com.sonymobile.home.permission.PROVIDER_INSERT_BADGE
        me.everything.badger.permission.BADGE_COUNT_READ me.everything.badger.permission.BADGE_COUNT_WRITE
    """.split(),
}


def permissions(p: Phone) -> None:
    """d. The finished app asks for what it needs, and for nothing else."""
    requested = p.sh(f"dumpsys package {APP}").split("requested permissions:")[1].split("install permissions:")[0]
    asked = set(re.findall(r"^\s+([\w.]+)", requested, re.M))
    (p.out / "permissions.txt").write_text("\n".join(sorted(asked)))
    equal("Permissions that nobody expects", sorted(asked - PERMISSIONS), [])
    equal("Permissions that are missing", sorted(PERMISSIONS - asked), [])


def take_picture(p: Phone) -> None:
    """In the emulator's own camera app."""
    p.until(lambda: p.front() not in (APP, ""), "The camera doesn't open")
    p.see(id="shutter_button", seconds=60)
    p.shot("camera")
    p.tap(p.see(id="shutter_button"))
    p.tap(p.see(id="done_button"))


def backup(p: Phone) -> None:
    """e. A backup goes out through the share sheet, is chosen again, compared, and replaces the budget; then back from the copy."""
    p.sh("rm -f /sdcard/Download/*")
    make_budget(p)
    new_payment(p, "10000")
    p.tap("Save expense")
    open_backup(p)
    p.tap("Export budget (JSON)")
    name = f"budget-{date.today()}.json"
    p.until(lambda: p.front() != APP, "No share sheet")
    p.see(re.compile(re.escape(name)))
    p.shot("share-sheet")
    # The emulator has no app that saves a file, so this does what one would: it reads what the app shares, and puts it in Downloads.
    p.sh(f"cp /data/data/{APP}/cache/{name} /sdcard/Download/{name}")
    p.sh("content call --method scan_volume --uri content://media --arg external_primary")
    file = json.loads(p.sh(f"cat /sdcard/Download/{name}"))
    equal("Payments in the file", [t["amount"] for t in file["transactions"] if t["amount"] < 0], [-10_000])
    p.back()
    p.see(f"Exported {name}")
    p.back()
    tab(p, "Plan")
    new_payment(p, "25000")
    p.tap("Save expense")
    p.see("Add transaction")
    equal("Payments", len(payments(p, START - 35_000)), 2)
    leave_register(p)

    open_backup(p)
    choose_file(p, name)
    p.see("Transactions: 2 in the file, 3 in the app now, different")
    p.see("Money on hand: IQD 490,000 in the file, IQD 465,000 in the app now, different")
    p.shot("compare")
    p.tap(p.scroll_to("Cancel"))
    p.see("Whole budget")
    p.back()
    equal("Payments after Cancel", len(payments(p, START - 35_000)), 2)
    leave_register(p)

    open_backup(p)
    choose_file(p, name)
    replace(p)
    p.shot("replaced")
    p.tap("Done")
    equal("Payments after the restore", len(payments(p, START - 10_000)), 1)
    p.kill()
    p.open()
    p.see("Add transaction", seconds=60)
    equal("Payments after the restore and a restart", len(payments(p, START - 10_000)), 1)
    p.shot("register-restored")
    leave_register(p)

    open_backup(p)
    p.tap(p.scroll_to(re.compile("^Restore the copy from")))
    p.see("Transactions: 3 in the file, 2 in the app now, different")
    replace(p)
    p.tap("Done")
    p.kill()
    p.open()
    p.see("Add transaction", seconds=60)
    equal("Payments, back from the copy", len(payments(p, START - 35_000)), 2)
    p.shot("register-back")


def open_backup(p: Phone) -> None:
    tab(p, "More")
    p.tap(p.scroll_to("Backup and export"))
    p.see("Whole budget")


def choose_file(p: Phone, name: str) -> None:
    p.tap(p.scroll_to("Choose a file"))
    p.until(lambda: p.front() != APP, "Android's file list doesn't open")
    p.see(re.compile("^Show roots$|^" + re.escape(name)))
    p.shot("files")
    p.tap(re.compile("^" + re.escape(name)))
    p.see("In the file", seconds=60)


def replace(p: Phone) -> None:
    p.tap(p.scroll_to("Use this backup"))
    p.see("Replace your budget?")
    p.shot("question")
    p.tap("Replace budget")
    p.see("Your budget was replaced.", seconds=90)


def app_lock(p: Phone) -> None:
    """f. The cover hides everything, Back leaves the app, and what was typed is there after the PIN."""
    make_budget(p)
    p.sh(f"locksettings set-pin {PIN}")
    try:
        tab(p, "More")
        p.tap(p.scroll_to("App lock"))
        p.tap("Immediately")
        p.shot("security")
        p.back()
        tab(p, "Plan")
        new_payment(p, "47250")
        before = [p.colour(75, 340), p.colour(100, 1308)]
        if before[0] == before[1]:
            raise Failed(f"Expense and Save aren't where the check of the cover looks: {before}")
        p.home()
        p.open()
        p.see(re.compile("^Unlock Budget$"))
        p.shot("prompt")  # black: Android keeps its PIN page out of pictures
        p.keyboard()
        p.back()  # closes the keyboard
        p.keyboard(False)
        p.back()  # closes the prompt
        p.see("Budget is locked")
        p.shot("cover")
        # uiautomator also lists what is under the cover, so the picture decides: where Expense and Save were, there is only paper.
        paper = p.colour(540, 1900)
        equal("The form shows through the cover", [p.colour(75, 340), p.colour(100, 1308)], [paper, paper])
        p.back()
        p.left()
        p.shot("left")
        p.open()
        p.see(re.compile("^Unlock Budget$"))
        p.keyboard()
        p.sh(f"input text {PIN}")
        p.sh("input keyevent KEYCODE_ENTER")
        p.see(re.compile("^47,250$|^Unfinished payment · 47,250$"))
        p.shot("unlocked")
    finally:
        p.sh(f"locksettings clear --old {PIN}")


def widget(p: Phone) -> None:
    """g. The quick add widget saves a payment while the app is closed."""
    make_budget(p)
    p.kill()
    place_widget(p, "Quick add", shots=True)
    p.see(id="qa_amount")
    p.shot("placed")
    chips(p)
    p.tap("Loan", id="qa_tab_3")
    for name in ("Got paid back", "Borrowed", "Paid back"):
        p.reads_whole(p.see(name))
    p.shot("loan")
    p.tap("Expense", id="qa_tab_0")
    p.tap("Generator")
    p.shot("chosen-chip")
    for d in "12500":
        p.tap(p.see(id=f"qa_key_{d}"))
    p.see("IQD 12,500", id="qa_amount")
    p.shot("typed")
    p.tap(p.see(id="qa_save"))
    p.see(re.compile("Saved"), id="qa_status")
    p.shot("saved")
    p.open()
    p.see("Add transaction", seconds=60)
    equal("Payments", len(payments(p, START - 12_500)), 1)
    p.shot("register")


def small_phone(p: Phone) -> None:
    """The short run on a small screen with large text: what has to be reached can be."""
    make_budget(p, shots=True)
    labels(p, "Plan", "Accounts", "Reports", "More")
    offered_look(p, "Registration & insurance", "123456789", "IQD 123,456,789 assigned to Registration & insurance")
    new_payment(p, "47250")
    p.shot("keypad")
    labels(p, "Expense", "Income", "Transfer", "Loan")
    p.keys("1111111")
    longest = p.see("472,501,111,111", id="amount")
    p.shot("twelve-digits")
    p.reads_whole(longest)
    beside = p.see(id="currency").box
    p.expect(longest.box[0] >= 0 and longest.box[2] <= beside[0], f"Twelve digits don't fit beside the currency: {longest.box}, {beside}")
    for _ in "1111111":
        p.tap("Delete digit", within="keypad")
    p.see("47,250", id="amount")
    # With the finger on a field, which is a large part of what shows of the form.
    for name in ("Name / note", "Payee"):
        p.scroll_to(name)
        p.drag(name, -120)
    p.shot("dragged")
    p.scroll_back()
    p.scroll_to("Payee")
    p.field("Payee")
    p.write("Corner shop")
    p.see("Corner shop")
    p.shot("keyboard")
    p.drag("Payee", 120)
    p.scroll_to("Payee")
    p.sh("input keyevent KEYCODE_ENTER")  # of a keyboard with a cable: closes the phone's, and adds no line
    p.keyboard(False)
    p.scroll_to("Corner shop")
    p.scroll_back()
    p.scroll_to("Name / note")
    p.field("Name / note")
    p.write("Bread, eggs and a very long list")
    p.see("Bread, eggs and a very long list")
    p.shot("long-note")
    equal("Over Save", p.is_free(p.see("Save expense")), None)
    p.back()
    p.keyboard(False)
    p.tap(p.scroll_to("Split"))
    p.keys("12250", pad="split-keypad")
    p.shot("split")
    p.tap("Done")
    p.see(re.compile(r"^Category, Split \(2\)"))
    p.see("35,000 left to split")
    p.shot("form")
    p.tap(re.compile(r"^Category, Split"))
    p.tap(re.compile("^Part 1 category"))
    pick_category(p, "Everyday", "Groceries")
    p.tap(re.compile("^Part 2 category"))
    pick_category(p, "Everyday", "Household")
    p.tap("Rest · 35,000")
    p.tap("Done")
    p.tap("Save expense")
    tab(p, "Accounts")
    p.tap(f"{ACCOUNT}, {money(START - 47_250)}")
    p.tap(p.scroll_to(re.compile("−47,250, balance")))
    p.see("Save changes")
    p.shot("edit")
    labels(p, "Expense", "Income")
    p.back()
    p.see("Select")
    choose_and_ask(p, re.compile("−47,250, balance"), "Delete 1 payment?")


JOURNEYS = {
    f.__name__: f
    for f in (
        first_start, split_with_rest, unfinished_payment, photos, backup, permissions, app_lock, widget, small_phone, update, capture, chaos, everyday, bill, many, plan, looks,
    )
}


def run(name: str, out: Path, apk: Path) -> bool:
    p = Phone(out / name, apk)
    p.sh("logcat -c")
    began = time.monotonic()
    error = None
    try:
        JOURNEYS[name](p)
        if p.wrong:
            raise Failed("; ".join(p.wrong))
    except Exception as e:  # noqa: BLE001: the next journey runs all the same
        error = f"{type(e).__name__}: {e}"
        traceback.print_exc()
        try:
            p.shot("FAILED")
            (p.out / "windows.txt").write_text(p.sh("dumpsys window displays"))
            (p.out / "input.txt").write_text(p.sh("dumpsys input"))
        except Exception:  # noqa: BLE001
            traceback.print_exc()
    log = p.adb("logcat", "-d", "-v", "time").decode(errors="replace")
    (p.out / "logcat.txt").write_text(log)
    if not error and re.search(rf"FATAL EXCEPTION[\s\S]{{0,200}}{re.escape(APP)}|ANR in {re.escape(APP)}", log):
        error = "The app crashed or stood still: see logcat.txt"
    print(f"{'FAILED' if error else 'passed'}  {name}  {time.monotonic() - began:.0f} s  {error or ''}", flush=True)
    return error is None


def main() -> int:
    apk, out, *names = sys.argv[1:]
    phone = Phone(Path(out), Path(apk))
    phone.adb("install", "-r", apk, timeout=300)
    phone.settle()
    return 0 if all([run(name, Path(out), Path(apk)) for name in names or JOURNEYS]) else 1


if __name__ == "__main__":
    sys.exit(main())
