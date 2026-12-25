"""Temporary: a build with one fault for each journey, to see each of them fail."""
from pathlib import Path


def change(path: str, old: str, new: str, count: int = 1) -> None:
    text = Path(path).read_text()
    assert text.count(old) == count, (path, old, text.count(old))
    Path(path).write_text(text.replace(old, new))


# first_start, small_phone: the keyboard covers Save
change("src/features/transactions/QuickAdd.tsx", '<KeyboardSpace testID="quick-add"', '<View testID="quick-add"')
change("src/features/transactions/QuickAdd.tsx", "</KeyboardSpace>", "</View>")
# split_with_rest: Rest takes 250 too few
change("src/features/transactions/splits.ts", "minorToDigits(Number(filled), currency)", "minorToDigits(Number(filled) - 250, currency)")
# unfinished_payment: nothing is kept
change("src/data/draftStore.ts", "if (mine !== pass || !isWanted()) return null;", "if (mine) return null;")
# photos: after a restart the picture isn't found
change("src/data/receiptQueue.ts", "    const here = f.uri(id);", "    const here = f.uri(id) && null;")
# backup: says that it replaced the budget, and didn't
change("src/data/restore.ts", "  const capture = captureStore(db);\n  const tx = createSqliteRepository(db, budgetId);", "  if (budgetId) return;\n  const capture = captureStore(db);\n  const tx = createSqliteRepository(db, budgetId);")
# app_lock: Back does nothing on the cover
change("src/ui/components/useHardwareBack.ts", "      BackHandler.exitApp();\n", "")
# widget: the entries are never fetched
change("src/platform/widgets.ts", "if (!native) return [];\n  const json = await native.takePending();", "if (native || !native) return [];\n  const json = await native!.takePending();")
