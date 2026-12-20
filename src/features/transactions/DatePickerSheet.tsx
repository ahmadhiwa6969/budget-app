import Feather from '@expo/vector-icons/Feather';
import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { today } from '../../data/serviceUtils';
import { Chip, MonthSwitcher, Sheet } from '../../ui/components';
import { theme } from '../../ui/theme';
import { addDays, dateLabel } from './format';

/** Date row: Today / Yesterday chips, the chosen date otherwise, and a calendar for any date. */
export function DateRow({ date, time, onChange }: { date: string; time: string | null; onChange: (d: string) => void }) {
  const [open, setOpen] = useState(false);
  const now = today();
  const label = dateLabel(date, now);
  const other = date !== now && date !== addDays(now, -1);
  return (
    <View style={styles.row}>
      <Text style={styles.label}>Date</Text>
      <View style={styles.right}>
        <Chip label="Today" selected={date === now} onPress={() => onChange(now)} />
        <Chip label="Yesterday" selected={date === addDays(now, -1)} onPress={() => onChange(addDays(now, -1))} />
        {other ? <Text style={styles.value}>{label}</Text> : null}
        {time ? <Text style={styles.time}>{time}</Text> : null}
        <Pressable accessibilityRole="button" accessibilityLabel="Pick a date" style={styles.icon} onPress={() => setOpen(true)}>
          <Feather name="calendar" size={20} color={theme.color.ink2} />
        </Pressable>
      </View>
      {open ? (
        <DatePickerSheet
          date={date}
          onPick={(d) => {
            onChange(d);
            setOpen(false);
          }}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </View>
  );
}

const WEEKDAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

/** A month grid (Sunday first); future dates allowed. `title` (optional) says what the date is for. */
export function DatePickerSheet({
  date,
  title,
  onPick,
  onClose,
}: {
  date: string;
  title?: string;
  onPick: (d: string) => void;
  onClose: () => void;
}) {
  const [month, setMonth] = useState(date.slice(0, 7));
  const [y, m] = month.split('-').map(Number);
  const lead = new Date(y, m - 1, 1).getDay();
  const days = new Date(y, m, 0).getDate();
  const cells: (string | null)[] = [
    ...Array<null>(lead).fill(null),
    ...Array.from({ length: days }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`),
  ];
  while (cells.length % 7) cells.push(null);
  const weeks = Array.from({ length: cells.length / 7 }, (_, i) => cells.slice(i * 7, i * 7 + 7));
  return (
    <Sheet visible onClose={onClose}>
      <View testID="date-sheet">
        {title ? (
          <Text accessibilityRole="header" style={styles.sheetTitle}>
            {title}
          </Text>
        ) : null}
        <MonthSwitcher month={month} onChange={setMonth} />
        <View style={styles.week}>
          {WEEKDAYS.map((d, i) => (
            <Text key={i} style={styles.weekday}>
              {d}
            </Text>
          ))}
        </View>
        {weeks.map((w, i) => (
          <View key={i} style={styles.week}>
            {w.map((d, j) =>
              d ? (
                <Pressable
                  key={d}
                  accessibilityRole="button"
                  accessibilityLabel={d}
                  accessibilityState={{ selected: d === date }}
                  onPress={() => onPick(d)}
                  style={[styles.day, d === date && styles.daySelected]}
                >
                  <Text style={[styles.dayText, d === date && styles.dayTextSelected]}>{Number(d.slice(8))}</Text>
                </Pressable>
              ) : (
                <View key={`e${j}`} style={styles.day} />
              ),
            )}
          </View>
        ))}
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingLeft: theme.space(3.5),
    paddingRight: theme.space(1),
    paddingVertical: theme.space(1),
  },
  label: { fontFamily: theme.font.regular, fontSize: 14, color: theme.color.muted },
  right: { flexDirection: 'row', alignItems: 'center', gap: theme.space(1.5), flexShrink: 1, flexWrap: 'wrap', justifyContent: 'flex-end' },
  value: { fontFamily: theme.font.semibold, fontSize: 14, color: theme.color.ink },
  time: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.muted, fontVariant: ['tabular-nums'] },
  icon: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  sheetTitle: { fontFamily: theme.font.semibold, fontSize: 18, color: theme.color.ink, marginBottom: theme.space(2) },
  week: { flexDirection: 'row', justifyContent: 'space-between', marginTop: theme.space(1) },
  weekday: { width: 44, textAlign: 'center', fontFamily: theme.font.medium, fontSize: 12, color: theme.color.muted },
  day: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  daySelected: { backgroundColor: theme.color.ink },
  dayText: { fontFamily: theme.font.medium, fontSize: 15, color: theme.color.ink, fontVariant: ['tabular-nums'] },
  dayTextSelected: { color: theme.color.surface },
});
