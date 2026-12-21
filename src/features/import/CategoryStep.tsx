import React, { useState } from 'react';
import { StyleSheet, Switch, Text, View } from 'react-native';
import { categoryName } from '../../domain/budget';
import { ADJUSTMENT_NAME, type CategoryTarget, type ImportMapping } from '../../domain/importPlan';
import type { MlCategory, MlFile } from '../../domain/moneyLover';
import type { Category, CategoryGroup } from '../../domain/types';
import { Button, ListRow, Sheet } from '../../ui/components';
import { switchColors } from '../../ui/switchColors';
import { theme } from '../../ui/theme';
import { screen } from '../settings/styles';
import { CategoryList } from '../transactions/CategoryPicker';
import { plural } from './format';

const createLabel = (name: string) => `Create "${name}" in Imported`;

function targetLabel(target: CategoryTarget | undefined, name: string, categories: Category[]): string {
  if (!target || target.kind === 'new') return createLabel(target?.name ?? name);
  const c = categories.find((x) => x.id === target.categoryId);
  return c ? categoryName(c) : createLabel(name);
}

/**
 * Categories step: each Money Lover category goes to an existing category (Ready to Assign
 * included) or a new one in the Imported group. Also holds the "Keep my current balances" switch.
 */
export function CategoryStep({
  file,
  mapping,
  categories,
  groups,
  onChange,
  onKeepBalances,
  disabled = false,
}: {
  file: MlFile;
  mapping: ImportMapping;
  categories: Category[];
  groups: CategoryGroup[];
  onChange: (name: string, target: CategoryTarget) => void;
  onKeepBalances: (on: boolean) => void;
  /** While syncing first or importing nothing can change: the import uses the mapping it started with. */
  disabled?: boolean;
}) {
  const [open, setOpen] = useState<MlCategory | null>(null);
  const current = open ? mapping.categories[open.name] : undefined;
  const pick = (target: CategoryTarget) => {
    if (open) onChange(open.name, target);
    setOpen(null);
  };

  return (
    <View testID="import-categories" style={styles.stack}>
      <View style={screen.card}>
        <Text style={screen.title}>Categories</Text>
        <Text style={screen.muted}>
          Choose where each Money Lover category goes. Transfers between wallets import as transfers.
        </Text>
        {file.categories.length > 0 ? (
          <View style={styles.list}>
            {file.categories.map((c) => {
              const label = targetLabel(mapping.categories[c.name], c.name, categories);
              return (
                <ListRow
                  key={c.name}
                  title={`${c.name} · ${plural(c.rows, 'row', 'rows')}`}
                  subtitle={label}
                  accessibilityLabel={`${c.name}, ${label}`}
                  onPress={() => setOpen(c)}
                  disabled={disabled}
                />
              );
            })}
          </View>
        ) : (
          <Text style={screen.text}>This file has only transfers.</Text>
        )}
      </View>
      <View style={[screen.card, styles.switchRow]}>
        <View style={styles.switchText}>
          <Text style={screen.title}>Keep my current balances</Text>
          <Text style={screen.muted}>
            {`Accounts that already have transactions get one "${ADJUSTMENT_NAME}" row, so today's balances stay the same.`}
          </Text>
        </View>
        <Switch
          accessibilityLabel="Keep my current balances"
          value={mapping.keepBalances}
          disabled={disabled}
          {...switchColors({ trackOn: true })}
          onValueChange={onKeepBalances}
        />
      </View>
      <Sheet visible={open !== null && !disabled} onClose={() => setOpen(null)}>
        {open ? (
          <View testID="category-picker">
            <Text style={styles.sheetTitle}>{`"${open.name}" goes to`}</Text>
            <Button variant="chip" label={createLabel(open.name)} onPress={() => pick({ kind: 'new', name: open.name })} />
            <View style={styles.gap} />
            <CategoryList
              categories={categories}
              groups={groups}
              allowReadyToAssign
              selectedId={current?.kind === 'existing' ? current.categoryId : null}
              onPick={(id) => pick({ kind: 'existing', categoryId: id })}
            />
          </View>
        ) : null}
      </Sheet>
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: theme.space(4) },
  list: { borderRadius: theme.radius.sm, overflow: 'hidden', borderWidth: 1, borderColor: theme.color.line },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: theme.space(3) },
  switchText: { flex: 1, gap: theme.space(1) },
  sheetTitle: { fontFamily: theme.font.semibold, fontSize: 18, color: theme.color.ink, marginBottom: theme.space(2) },
  gap: { height: theme.space(2) },
});
