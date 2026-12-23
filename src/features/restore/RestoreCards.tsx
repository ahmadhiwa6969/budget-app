import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Button } from '../../ui/components';
import { theme } from '../../ui/theme';
import { screen } from '../settings/styles';
import type { Restore } from './useRestore';
import { copyLabel } from './words';

/** On Backup and export: choosing a backup, and the copies that this phone made. */
export function RestoreCards({ restore, disabled }: { restore: Restore; disabled: boolean }) {
  const isOff = disabled || restore.isPicking;
  return (
    <>
      <View style={screen.card}>
        <Text style={screen.title}>Restore a backup</Text>
        {restore.canRestore ? (
          <>
            <Text style={screen.muted}>
              Replaces your budget with one from a file made with Export budget (JSON). You see both and decide before anything changes.
            </Text>
            <Button variant="dark" label="Choose a file" busy={restore.isPicking} disabled={disabled} onPress={restore.choose} />
          </>
        ) : (
          <Text style={screen.muted}>Restore works in the Android app.</Text>
        )}
      </View>
      {restore.copies.length > 0 ? (
        <View style={screen.card}>
          <Text style={screen.title}>Copies on this phone</Text>
          <Text style={screen.muted}>
            Made before a restore, or when the app signed you out with changes that hadn't synced. They are deleted when you sign out.
          </Text>
          {restore.copies.map((copy) => {
            const label = copyLabel(copy);
            return (
              <View key={copy.name} style={styles.copy}>
                <Text style={[screen.text, styles.when]}>{label}</Text>
                <View style={screen.row}>
                  <Button
                    variant="chip"
                    label="Restore"
                    accessibilityLabel={`Restore the copy from ${label}`}
                    disabled={isOff}
                    onPress={() => restore.chooseCopy(copy.name)}
                  />
                  <Button
                    variant="chip"
                    label="Share"
                    accessibilityLabel={`Share the copy from ${label}`}
                    disabled={isOff}
                    onPress={() => void restore.share(copy.name)}
                  />
                </View>
              </View>
            );
          })}
          {restore.shareError ? <Text style={screen.error}>{restore.shareError}</Text> : null}
        </View>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  copy: {
    gap: theme.space(2),
    paddingTop: theme.space(3),
    marginTop: theme.space(1),
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.color.line,
  },
  when: { color: theme.color.ink },
});
