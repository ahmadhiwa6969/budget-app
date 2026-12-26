"""How it looks at night, with larger text and without buttons below. Pictures for who judges them, and checks that words are whole."""

import re

from phone import Failed, Phone
from steps import ACCOUNT, START, chips, labels, make_budget, money, new_payment, payments, pick_category, place_widget, tab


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
    payments(p, START - 12_500)
    p.shot("register")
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

    p.home()
    place_widget(p, "Balance", shows=ACCOUNT, shots=True)
    p.see(f"IQD {money(START - 12_500)}", id="bal_amount")
    p.see(ACCOUNT, id="bal_name")
    p.shot("balance")
    p.reads_whole(p.see(id="bal_amount"))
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


def height(box: tuple[int, int, int, int]) -> int:
    return box[3] - box[1]
