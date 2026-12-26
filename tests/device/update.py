"""An update over the version that the owner has: nothing is lost."""

import re

from phone import APP, Phone
from steps import START, enter_split, equal, is_orange, leave_register, make_budget, money, names, new_payment, payments, pick_category, place_widget, push_receipt


def update(p: Phone) -> None:
    """APK 17's version, in use, is replaced by this one: the payments, the split, the photo, the widget and what was being typed are there."""
    push_receipt(p)
    p.adb("uninstall", APP)
    p.adb("install", str(p.apk.with_name("device-test-old.apk")), timeout=300)
    p.settle()
    old = installed(p)
    make_budget(p)
    new_payment(p, "18000")
    p.tap("Category, None")
    pick_category(p, "Everyday", "Groceries")
    p.tap(p.scroll_to("Receipt, Add a photo"))
    p.tap("Choose a photo")
    p.left()
    p.tap(re.compile("^Photo taken"))
    p.see("Photo", within="receipt", seconds=60)
    p.tap("Save expense")
    p.see("Add transaction")
    enter_split(p)
    p.tap("Save expense")
    p.see("Add transaction")
    equal("Payments before", len(payments(p, START - 65_250)), 2)
    p.shot("before-register")
    p.home()
    place_widget(p, "Quick add")
    p.see(id="qa_amount")
    p.shot("before-widget")
    p.open()
    leave_register(p)
    new_payment(p, "3000")
    p.field("Payee")
    p.write("Corner shop")
    p.see("Corner shop")
    p.kill()

    p.adb("install", "-r", str(p.apk), timeout=300)
    p.settle()
    equal("Another program than before", installed(p) != old, True)

    # The widget comes first: it opens the old data without the app's screens.
    p.see(id="qa_amount")
    p.shot("widget")
    chip = next(n for n in p.find() if re.fullmatch(r"qa_chip_\d", n.id) and n.text not in ("Groceries", "Household"))
    category = " ".join(chip.text.split())
    p.tap(chip)
    for d in "8000":
        p.tap(p.see(id=f"qa_key_{d}"))
    p.see("IQD 8,000", id="qa_amount")
    p.tap(p.see(id="qa_save"))
    p.see(re.compile("Saved"), id="qa_status")
    p.shot("widget-saved")

    p.open()
    p.see("Unfinished payment · 3,000", seconds=60)
    p.see(f"IQD {money(START)}", id="rta-amount")
    p.shot("plan")
    p.scroll_to(f"Groceries, available {money(-30_250)}")
    p.scroll_to(f"Household, available {money(-35_000)}")
    rows = payments(p, START - 73_250)
    p.shot("register")
    equal("Payments", sorted(names(rows)), sorted([f"{category}, −8,000", "Split, −47,250", "Groceries, −18,000"]))
    p.tap(re.compile("^Split, −47,250"))
    p.see("Category, Split (2)")
    p.tap("Category, Split (2)")
    p.see("Part 1, Groceries, 12,250")
    p.see("Part 2, Household, 35,000")
    p.shot("split")
    p.tap("Done")
    p.tap("Close")
    p.tap(re.compile("−18,000, balance .*has a photo"))
    p.scroll_to("Photo", within="receipt")
    p.tap("Photo", within="receipt")
    x, y = p.see(id="photo-viewer").center
    p.until(lambda: is_orange(p.colour(x, y)), "The viewer doesn't show the orange receipt")
    p.shot("photo")
    p.back()
    p.tap("Close")
    p.see(id="register-balance")
    leave_register(p)

    p.scroll_back()
    p.tap("Continue the unfinished payment")
    p.see("3,000", id="amount")
    p.see("Corner shop")
    p.tap("Save expense")
    p.see("Add transaction")
    p.kill()
    p.open()
    p.see(f"IQD {money(START - 3_000)}", id="rta-amount", seconds=60)  # it has no category yet
    p.never(re.compile("Unfinished payment"))
    equal("Payments at the end", len(payments(p, START - 76_250)), 4)
    p.shot("end")


def installed(p: Phone) -> str:
    """What the installed program is, by its content."""
    return p.sh(f"sha256sum $(pm path {APP} | cut -d: -f2)").split()[0]
