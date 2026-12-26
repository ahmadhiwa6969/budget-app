"""Payment capture, from Android's own page to turning it off. A small app of the tests (pay-app/) stands for a payment app."""

import re
import shlex

from phone import APP, Phone
from steps import START, equal, make_budget, names, payments, pick_category, tab

PAY = "app.budget.testpay"
OTHER = "app.budget.testother"  # the same app under another name, which nobody chooses
CODE = "482913"
SHOP = "Corner Shop"


def post(p: Phone, text: str, by: str = PAY) -> None:
    """A notification of the payment app."""
    p.sh(f"am broadcast --include-stopped-packages -n {by}/{PAY}.Post --es text {shlex.quote(text)}")
    shown(p, text)


def shown(p: Phone, text: str) -> None:
    """Android has the notification. Without it, that Budget kept nothing of it would prove nothing."""
    p.until(lambda: text in p.sh("dumpsys notification --noredact"), f"Android doesn't show {text!r}")


def capture(p: Phone) -> None:
    """A new wording asks, a taught one waits for approval, a login code and other apps' messages leave no trace, and turning off ends it."""
    for file, package in (("pay.apk", PAY), ("other.apk", OTHER)):
        p.adb("install", "-r", str(p.apk.with_name(file)))
        p.sh(f"pm grant {package} android.permission.POST_NOTIFICATIONS")
    make_budget(p)
    open_settings(p)
    p.tap("Set up")
    p.tap(p.scroll_to("Choose apps"))
    p.see("Choose your payment apps")
    p.field("Search apps")
    p.write("Test")
    p.tap("Test Pay")
    p.shot("apps")
    p.tap("Continue")
    p.tap("Test Pay, IQD account: Qi Card")
    p.shot("accounts")
    p.tap(p.scroll_to("Turn on"))
    p.see("Allow notification access")
    p.shot("access")
    p.tap("Open Android settings")
    p.until(lambda: p.front() != APP, "Android's page doesn't open")
    p.see(re.compile("^Allow notification access"))
    p.shot("android-page")
    p.tap(re.compile("^Allow notification access"))
    allow = p.see(re.compile("^Allow$", re.I))
    p.shot("android-question")
    p.tap(allow)
    p.until(lambda: any(n.checked for n in p.find()), "Android's switch stays off")
    p.back()
    p.see("Capture is on")
    p.shot("on")

    # Another app's payment, which nobody chose, and a login code of the chosen one. The page is open meanwhile, and changes by itself.
    p.never(re.compile("not kept"))
    post(p, "You paid IQD 77,000 at Elsewhere", by=OTHER)
    post(p, f"Your login code is {CODE}. Don't share it.")
    p.see(re.compile("^1 not kept"))
    p.shot("changed")
    p.home()
    post(p, f"You paid IQD 12,500 at {SHOP}")
    heard(p, "12,500")
    p.open()
    p.see(re.compile("not kept: looked like a code"))
    p.see(re.compile("^1 not kept"))
    p.shot("counted")
    leave_settings(p)
    p.tap("From your payment apps, 1 to check")
    p.see("CHECK THESE")
    p.shot("list")
    p.tap(re.compile(r"^Test Pay, Today .*New kind of message"))
    p.see(SHOP, id="chosen-name")
    p.see("Amount, IQD 12,500")
    p.shot("form")
    p.tap(p.scroll_to("Category, Needs a category"))
    pick_category(p, "Everyday", "Groceries")
    p.see("Category, Groceries")
    p.shot("filled")
    p.tap("Save")
    p.see("Nothing to review.")

    # The same wording again. Android had taken the app's memory, and connects the listener again by itself.
    p.home()
    p.sh(f"kill -9 {p.pid()}")
    p.until(p.pid, "Android doesn't start the listener again", seconds=90)
    post(p, f"You paid IQD 8,250 at {SHOP}")
    heard(p, "8,250")
    # At once, so mostly in the same minute, which is all that a payment says of its time.
    post(p, f"You paid IQD 3,000 at {SHOP}")
    heard(p, "3,000")
    p.open()
    p.tap("From your payment apps, 2 to approve", seconds=60)
    p.see("READY TO APPROVE")
    p.never("CHECK THESE")
    p.shot("ready")
    p.tap(re.compile("^Approve .*3,000"))
    p.gone(re.compile("^Approve .*3,000"))
    p.tap(re.compile("^Approve .*8,250"))
    p.see("Nothing to review.")
    p.back()
    p.see("Add transaction")
    p.never(re.compile("^From your payment apps"))
    # The last one first, as they came.
    equal("Payments", names(payments(p, START - 23_750)), [f"{SHOP}, −3,000", f"{SHOP}, −8,250", f"{SHOP}, −12,500"])
    p.shot("register")
    p.back()
    p.see("Total")
    equal("Files that hold the login code", kept(p, CODE), "")
    equal("Files that hold another app's message", kept(p, "Elsewhere"), "")

    open_settings(p)
    p.see("Capture is on")
    p.tap(p.scroll_to("Turn off"))
    p.tap("Turn off and delete")
    p.see("Add payments automatically")
    p.shot("off")
    p.home()
    post(p, f"You paid IQD 6,000 at {SHOP}")
    p.sh("sleep 5")
    equal("Files that hold what came after turning off", kept(p, "6,000 at"), "")
    p.open()
    # Back in front the app covers itself until it knows whether to lock; until then Back does nothing.
    p.see("Add payments automatically")
    leave_settings(p)
    p.never(re.compile("^From your payment apps"))
    equal("Payments at the end", len(payments(p, START - 23_750)), 3)


def heard(p: Phone, text: str) -> None:
    """Android passes messages on after a moment, and the app looks for them when it comes to the front."""
    p.until(lambda: "notification_capture.xml" in kept(p, text), f"The message with {text} isn't captured")


def open_settings(p: Phone) -> None:
    tab(p, "More")
    p.tap(p.scroll_to(re.compile("^Payment capture, ")))
    p.see(re.compile("^(Add payments automatically|Capture is on)$"))


def leave_settings(p: Phone) -> None:
    p.back()
    tab(p, "Plan")
    p.see("Add transaction")


def kept(p: Phone, text: str) -> str:
    """The app's own files that hold this text."""
    return p.sh(f"grep -rlF {shlex.quote(text)} /data/data/{APP} || true")
