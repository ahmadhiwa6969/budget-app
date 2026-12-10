import Feather from '@expo/vector-icons/Feather';
import { useRouter } from 'expo-router';
import React, { useMemo } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { theme } from '../../ui/theme';
import { needsCategoryItems } from './balances';
import { editHref, useToggleCleared } from './registerActions';
import { RegisterRow } from './RegisterRow';
import { useLedger } from './useLedger';

/** The Plan's "Needs a category" link: uncategorised rows across all on-budget accounts. */
export function NeedsCategoryScreen() {
  const router = useRouter();
  const ledger = useLedger();
  const toggle = useToggleCleared();
  const items = useMemo(() => (ledger ? needsCategoryItems(ledger) : []), [ledger]);
  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="All accounts"
          style={styles.back}
          onPress={() => router.setParams({ filter: undefined })}
        >
          <Feather name="chevron-left" size={26} color={theme.color.ink2} />
        </Pressable>
        <Text accessibilityRole="header" style={styles.title}>
          Needs a category
        </Text>
      </View>
      {ledger ? (
        <FlatList
          data={items}
          keyExtractor={(i) => i.tx.id}
          contentContainerStyle={styles.listContent}
          ListEmptyComponent={<Text style={styles.empty}>Everything has a category.</Text>}
          renderItem={({ item }) => (
            <RegisterRow
              item={item}
              onToggleCleared={() => toggle(item.tx)}
              onPress={() => router.push(editHref(item.tx.id))}
            />
          )}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.color.bg },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: theme.space(2),
    paddingTop: theme.space(5),
    paddingBottom: theme.space(3),
  },
  back: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  title: { fontFamily: theme.font.semibold, fontSize: 20, color: theme.color.ink, marginLeft: theme.space(1) },
  listContent: { paddingBottom: theme.space(10) },
  empty: {
    fontFamily: theme.font.regular,
    fontSize: 14,
    color: theme.color.muted,
    textAlign: 'center',
    paddingVertical: theme.space(8),
  },
});
