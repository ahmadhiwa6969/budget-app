"""How it looks at night, with larger text and without buttons below. Pictures for who judges them, and checks that words are whole."""

import re

from phone import Failed, Phone
from plan import offered_look
from steps import ACCOUNT, DATABASE, START, chips, choose_and_ask, labels, make_budget, money, new_payment, payments, pick_category, place_widget, tab

KURDISH = "خواردنی دەرەوە"  # food outside


def looks(p: Phone) -> None:
    """Dark mode, gesture navigation and text at 1.3: the main screens, both widgets, and the balance widget's choice of an account."""
    p.sh("cmd uimode night yes; settings put system font_scale 1.3")
    p.sh("cmd overlay enable-exclusive --category com.android.internal.systemui.navbar.gestural")
    p.until(lambda: "navigationBars" not in p.bars() or height(p.bars()["navigationBars"]) < 100, "The bar with three buttons stays")
    p.settle()
    make_budget(p, shots=True)
    if sum(p.colour(540, 300)) > 200:
        raise Failed(f"The app isn't dark: {p.colour(540, 300)}")
    new_payment(p, "12500")
    labels(p, "Expense", "Income", "Transfer", "Loan")
    p.tap("Category, None")
    p.see("Everyday", within="category-list")
    p.shot("category")
    pick_category(p, "Everyday", "Eating out")
    p.shot("add")
    p.field("Payee")
    p.write("Corner shop")
    p.see("Corner shop")
    p.shot("keyboard")
    p.tap("Save expense")
    p.see("Add transaction")
    p.shot("plan")
    labels(p, "Plan", "Accounts", "Reports", "More")
    offered_look(p, "National electricity", "75000", "IQD 75,000 assigned to National electricity")
    p.scroll_back()
    payments(p, START - 12_500)
    p.shot("register")
    choose_and_ask(p, re.compile("^Corner shop, −12,500"), "Delete 1 payment?")
    p.back()
    p.see("Total")
    p.shot("accounts")
    tab(p, "Reports")
    p.see(re.compile("^Forecast|^Spending"))
    p.shot("reports")
    share = height(p.see("100%").box)
    p.expect(share < 60 * 1.3, f"100% breaks into two lines: {share} pixels high")
    tab(p, "More")
    p.see("Appearance")
    p.shot("more")
    p.tap(p.scroll_to(re.compile("^Payment capture, ")))
    p.see("Add payments automatically")
    p.shot("capture")
    p.back()

    # A category in Kurdish, whose letters are higher and lower than Latin ones. The driver can't type them.
    p.kill()
    p.sh(f"""sqlite3 {DATABASE} "update categories set name = '{KURDISH}' where name = 'Eating out'" """)
    p.open()
    p.see("Add transaction", seconds=60)
    p.scroll_to(re.compile(f"^{KURDISH}, "))
    p.shot("kurdish")

    p.home()
    place_widget(p, "Balance", shows=ACCOUNT, shots=True)
    p.see(f"IQD {money(START - 12_500)}", id="bal_amount")
    p.see(ACCOUNT, id="bal_name")
    p.shot("balance")
    p.reads_whole(p.see(id="bal_amount"))
    is_dark(p, "bal_root")
    p.tap(p.see(id="bal_switch"))
    p.see("Show on widget")
    p.shot("balance-switch")
    p.tap("Ready to Assign")
    p.see(f"IQD {money(START)}", id="bal_amount")
    p.home()
    place_widget(p, "Quick add")
    p.see(id="qa_amount")
    p.shot("quick-add")
    for name in ("Income", "Transfer", "Loan"):
        p.reads_whole(p.see(name))
    p.reads_whole(p.see(id="qa_amount"))
    p.reads_whole(p.see("Qi Card · IQD ›", id="qa_pick_0"))
    is_dark(p, "qa_root")
    p.expect(any(n.desc == KURDISH and len(n.text.split("\n")) == 2 for n in p.find()), "The Kurdish name isn't on two lines of a chip")
    chips(p)
    p.tap("Loan", id="qa_tab_3")
    p.see("Person", id="qa_pick_0")
    p.reads_whole(p.see("Expense"))
    for name in ("Got paid back", "Borrowed", "Paid back"):
        p.reads_whole(p.see(name), is_full=True)
    p.shot("quick-add-loan")
    p.reads_whole(p.see(id="qa_amount"))
    # The most that stands beside the amount.
    p.tap("Paid back")
    p.see("Category", id="qa_pick_2")
    for key in ("2", "5", "0", "000"):
        p.tap(key, id=f"qa_key_{key}")
    p.see("IQD 250,000", id="qa_amount")
    p.shot("quick-add-paid-back")
    for id in ("qa_amount", "qa_pick_0", "qa_pick_1", "qa_pick_2"):
        p.reads_whole(p.see(id=id))
    # As many digits as it takes. The names give way, the amount doesn't.
    p.tap("000", id="qa_key_000")
    p.tap("000", id="qa_key_000")
    p.see(re.compile("^(IQD )?250,000,000,000$"), id="qa_amount")
    p.shot("quick-add-longest")
    p.reads_whole(p.see(id="qa_amount"))

    # Last of all: a launcher that has just let go of a widget may crash when it is given another one.
    # As narrow as it goes. Holding it brings the handles; those from placing it may be there still or not.
    p.home()
    left, top, right, bottom = p.see(id="bal_root").box
    p.sh(f"input swipe {left + 30} {bottom - 30} {left + 30} {bottom - 30} 1500")
    # While it could still be moved, the launcher shows everything smaller.
    p.until(lambda: [n.box for n in p.find(id="bal_root")] == [(left, top, right, bottom)], "The launcher still moves the widget")
    p.shot("balance-handles")
    p.sh(f"input swipe {right} {(top + bottom) // 2} {left + 60} {(top + bottom) // 2} 1500")
    p.until(lambda: p.see(id="bal_root").box[2] < right - 100, "The balance widget doesn't get narrower")
    p.home()
    p.see(re.compile(f"^(IQD )?{money(START)}$"), id="bal_amount")
    p.shot("balance-narrow")
    p.reads_whole(p.see(id="bal_amount"))


def is_dark(p: Phone, widget: str) -> None:
    """Its own ground, at the left edge, above the handle that the launcher may show there."""
    left, top, _, bottom = p.see(id=widget).box
    ground = p.colour(left + 15, top + (bottom - top) // 3)
    p.expect(sum(ground) < 200, f"{widget} isn't dark: {ground}")


def height(box: tuple[int, int, int, int]) -> int:
    return box[3] - box[1]
