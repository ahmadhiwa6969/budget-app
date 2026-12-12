import Feather from '@expo/vector-icons/Feather';
import type { BottomTabBarProps } from 'expo-router/js-tabs';
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { theme } from '../../ui/theme';

type Item = { label: string; icon: React.ComponentProps<typeof Feather>['name']; route: string; also?: string[] };

/** The tabs, in order. An account's register belongs to Accounts. */
const ITEMS: Item[] = [
  { label: 'Plan', icon: 'pie-chart', route: 'plan' },
  { label: 'Accounts', icon: 'credit-card', route: 'accounts' },
  { label: 'Reports', icon: 'bar-chart-2', route: 'reports' },
  { label: 'More', icon: 'menu', route: 'more' },
];

/** Left side navigation for the wide layout (≥1024 px): used as the Tabs `tabBar`. */
export function SideNav({ state, emitter, navigateToTab }: BottomTabBarProps) {
  const current = state.routes[state.index]?.name;
  return (
    <View testID="side-nav" style={styles.root}>
      <Text style={styles.brand}>Budget</Text>
      {ITEMS.map((item) => {
        const active = current === item.route || !!item.also?.includes(current ?? '');
        const color = active ? theme.color.accent : theme.color.ink2;
        const onPress = () => {
          const target = state.routes.find((r) => r.name === item.route);
          if (!target) return;
          const event = emitter.emit({ type: 'tabPress', target: target.key, canPreventDefault: true });
          if (current !== target.name && !event.defaultPrevented) navigateToTab(target.key);
        };
        return (
          <Pressable
            key={item.route}
            accessibilityRole="tab"
            accessibilityLabel={item.label}
            accessibilityState={{ selected: active }}
            onPress={onPress}
            style={[styles.item, active && styles.itemActive]}
          >
            <Feather name={item.icon} size={20} color={color} />
            <Text style={[styles.label, { color }]}>{item.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    width: 232,
    backgroundColor: theme.color.surface,
    borderRightWidth: 1,
    borderRightColor: theme.color.line,
    paddingHorizontal: theme.space(3),
    paddingTop: theme.space(6),
    gap: theme.space(1),
  },
  brand: {
    fontFamily: theme.font.bold,
    fontSize: 20,
    color: theme.color.ink,
    paddingHorizontal: theme.space(3),
    marginBottom: theme.space(4),
  },
  item: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space(3),
    paddingHorizontal: theme.space(3),
    borderRadius: theme.radius.md,
  },
  itemActive: { backgroundColor: theme.color.chip },
  label: { fontFamily: theme.font.semibold, fontSize: 15 },
});
