import { type Href, useRouter } from 'expo-router';
import React, { useState } from 'react';
import { StyleSheet, Switch, Text, View } from 'react-native';
import { today } from '../../data/serviceUtils';
import { ruleLabel } from '../../domain/schedule';
import type { Account } from '../../domain/types';
import { switchColors } from '../../ui/switchColors';
import { theme } from '../../ui/theme';
import { FormRow, type Mode } from '../transactions/parts';
import { EndsSheet } from './EndsSheet';
import { defaultRemind, endsError, endsLabel, type RepeatDraft } from './repeatDraft';
import { RepeatSheet } from './RepeatSheet';

/**
 * Rows of a details card: Repeat, then (once repeating) Ends and Remind me. `startDate` is the first
 * date: Ends opens its calendar there and reads "Ends before it starts" for an earlier end date.
 * `allowNever: false` (an existing schedule) leaves Never out of the Repeat sheet.
 */
export function RepeatRows({
  value,
  onChange,
  mode,
  toAccount,
  startDate = today(),
  allowNever = true,
}: {
  value: RepeatDraft;
  onChange: (v: RepeatDraft) => void;
  mode: Mode;
  toAccount?: Account;
  startDate?: string;
  allowNever?: boolean;
}) {
  const [sheet, setSheet] = useState<'repeat' | 'ends' | null>(null);
  const remind = value.remind ?? defaultRemind(mode, toAccount);
  return (
    <>
      <FormRow label="Repeat" value={value.rule ? ruleLabel(value.rule) : 'Never'} onPress={() => setSheet('repeat')} />
      {value.rule ? (
        <>
          <FormRow
            label="Ends"
            value={endsLabel(value.ends)}
            sub={endsError(value, startDate) ?? undefined}
            onPress={() => setSheet('ends')}
          />
          <View style={styles.toggle}>
            <Text style={styles.label}>Remind me</Text>
            <Switch
              accessibilityLabel="Remind me"
              value={remind}
              onValueChange={(on) => onChange({ ...value, remind: on })}
              {...switchColors({ thumb: true, trackOn: true, trackOff: true })}
            />
          </View>
        </>
      ) : null}
      {sheet === 'repeat' ? (
        <RepeatSheet
          rule={value.rule}
          allowNever={allowNever}
          onPick={(rule) => {
            onChange({ ...value, rule });
            setSheet(null);
          }}
          onClose={() => setSheet(null)}
        />
      ) : null}
      {sheet === 'ends' ? (
        <EndsSheet
          ends={value.ends}
          startDate={startDate}
          onPick={(ends) => {
            onChange({ ...value, ends });
            setSheet(null);
          }}
          onClose={() => setSheet(null)}
        />
      ) : null}
    </>
  );
}

/** In place of Repeat when editing a row a schedule entered: opens the schedule. */
export function EditScheduleRow({ scheduleId }: { scheduleId: string }) {
  const router = useRouter();
  return <FormRow label="Schedule" value="Edit schedule" onPress={() => router.push(`/schedule/${scheduleId}` as Href)} />;
}

const styles = StyleSheet.create({
  toggle: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: theme.space(3.5),
    paddingVertical: theme.space(1),
    borderBottomWidth: 1,
    borderBottomColor: theme.color.line,
  },
  label: { fontFamily: theme.font.regular, fontSize: 14, color: theme.color.muted },
});
