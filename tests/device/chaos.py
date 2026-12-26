"""Random fingers. What they do is the same for the same seed, as far as the app answers in the same time."""

import re
import sqlite3
from contextlib import closing

from phone import APP, Failed, Phone
from steps import START, enter_split, make_budget, new_payment, payments, tab

SEEDS = (11, 22, 33)
PRESSES = 300  # before the app is sent away, and again when it is back; in each of STARTS, for each seed
STARTS = ("Expense", "Transfer", "Loan", "Accounts")
DATABASE = f"/data/data/{APP}/files/SQLite/budget.db"


def chaos(p: Phone) -> None:
    """Thousands of random presses and swipes, with the app sent away and killed in between. Neither it nor a screen crashes, and its money still adds up."""
    p.sh("logcat -G 16M")
    make_budget(p)
    new_payment(p, "12500")
    p.tap("Save expense")
    p.see("Add transaction")
    enter_split(p)
    p.tap("Save expense")
    p.see("Add transaction")
    payments(p, START - 59_750)
    p.back()
    # No pulling down of Android's own panel, and no way out of the app by the bar below.
    p.sh("cmd statusbar disable-for-setup true")
    try:
        for seed in SEEDS:
            for part, start in enumerate(STARTS):
                begin(p, start)
                monkey(p, seed * 100 + part * 10)
                p.home()
                p.open()
                monkey(p, seed * 100 + part * 10 + 1)
                p.shot(f"{seed}-{start}")
                if p.pid() and part % 2:
                    p.sh(f"kill -9 {p.pid()}")  # without a warning, as when the phone runs out of memory
            adds_up(p, seed)
    finally:
        p.sh("cmd statusbar disable-for-setup false")


def begin(p: Phone, start: str) -> None:
    """Where fingers can do something with money: from Plan alone they seldom come that far."""
    p.kill()
    p.open()
    p.see("Add transaction", seconds=60)
    if start == "Accounts":
        return tab(p, "Accounts")
    p.tap("Add transaction")
    p.tap(start)
    p.keys("4700")


def monkey(p: Phone, seed: int) -> None:
    p.open()
    kinds = "--pct-touch 60 --pct-motion 28 --pct-pinchzoom 1 --pct-nav 0 --pct-majornav 3 --pct-syskeys 0 --pct-appswitch 3 --pct-trackball 0 --pct-rotation 0 --pct-flip 0 --pct-anyevent 5"
    said = p.sh(f"monkey -p {APP} -s {seed} --throttle 60 {kinds} -v {PRESSES} 2>&1 || true", timeout=600)
    (p.out / f"monkey-{seed}.txt").write_text(said)
    if "Monkey finished" not in said:
        raise Failed(f"Seed {seed}: the app crashed or stood still: {re.findall(r'^// .*', said, re.M)[:3]}")
    # A fault in a screen doesn't end the app: it shows its own page about it.
    if errors := re.findall(r"Error: .*", p.sh("logcat -d -s ReactNativeJS:E")):
        p.shot(f"error-{seed}")
        raise Failed(f"Seed {seed}: {errors[0]}")


def rows(db: sqlite3.Connection, sql: str) -> list[tuple]:
    return db.execute(sql).fetchall()


def adds_up(p: Phone, seed: int) -> None:
    """What the app shows for each account is the sum of its payments, and the payments fit together."""
    p.kill()
    folder = p.out / f"after-{seed}"
    folder.mkdir()
    for end in ("", "-wal"):
        (folder / f"budget.db{end}").write_bytes(p.adb("exec-out", f"cat {DATABASE}{end} 2>/dev/null || true"))
    with closing(sqlite3.connect(folder / "budget.db")) as db:
        damage = {
            "database": [r for r in rows(db, "pragma integrity_check") if r != ("ok",)],
            "halves of transfers": rows(db, """
                select t.id from transactions t left join transactions o on o.id = t.transfer_peer_id and not o.deleted
                where not t.deleted and t.kind = 'transfer' and (o.id is null or o.transfer_peer_id != t.id)"""),
            "transfers that lose money": rows(db, """
                select t.id, t.amount, o.amount from transactions t join transactions o on o.id = t.transfer_peer_id
                join accounts a on a.id = t.account_id join accounts b on b.id = o.account_id
                where not t.deleted and t.kind = 'transfer' and a.currency = b.currency and t.amount + o.amount != 0"""),
            "splits": rows(db, """
                select t.id, t.amount, sum(s.amount) from transactions t left join subtransactions s on s.transaction_id = t.id and not s.deleted
                where not t.deleted and t.kind = 'split' group by t.id having t.amount is not sum(s.amount)"""),
            "amounts in dinars": rows(db, """
                select t.id, t.amount, t.amount_iqd from transactions t join accounts a on a.id = t.account_id
                where not t.deleted and a.currency = 'IQD' and t.amount != t.amount_iqd"""),
        }
        accounts = rows(db, """
            select a.name, a.type, coalesce(sum(t.amount), 0) from accounts a left join transactions t on t.account_id = a.id and not t.deleted
            where not a.deleted and not a.closed group by a.id order by a.sort""")
        count = rows(db, "select count(*) from transactions where not deleted")[0][0]
    if wrong := {name: found for name, found in damage.items() if found}:
        raise Failed(f"Seed {seed}: doesn't fit together: {wrong}")
    p.open()
    p.see("Add transaction", seconds=60)
    tab(p, "Accounts")
    p.see("Total")
    for name, kind, balance in accounts:
        p.scroll_back()
        row = p.scroll_to(re.compile(f"^{re.escape(name)}, "))
        shown = amount(row.desc[len(name) + 2 :])
        if shown != (abs(balance) if kind == "liability" else balance):
            raise Failed(f"Seed {seed}: {row.desc!r}, but its payments make {balance}")
    p.shot(f"accounts-{seed}")
    print(f"NOTE  chaos: seed {seed}: {count} payments on {len(accounts)} accounts add up", flush=True)


def amount(text: str) -> int:
    """The number without its commas and point, as the database has it."""
    return int(re.sub(r"\D", "", text) or 0) * (-1 if "−" in text else 1)
