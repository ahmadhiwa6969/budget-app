import { useRouter } from "expo-router";
import React, { useCallback, useEffect, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { getSaveLog, widgetsAvailable, type SaveLogEvent } from "../../platform/widgets";
import { Button } from "../../ui/components";
import { ScreenHeader } from "../categories/ScreenHeader";
import { screen } from "./styles";

const pad = (n: number) => String(n).padStart(2, "0");

/** "2026-12-12 14:03:05" in the phone's time zone. */
function stamp(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** The save log as plain text, newest first, one step per line (selectable, to copy into a bug report). */
export function formatSaveLog(events: SaveLogEvent[]): string {
  return [...events]
    .reverse()
    .map((e) => `${stamp(e.at)}  ${e.stage}`)
    .join("\n");
}

/** More → Widgets: the quick add widget's save log, to see where a widget save stopped without adb. */
export function WidgetsScreen() {
  const router = useRouter();
  const [events, setEvents] = useState<SaveLogEvent[] | null>(null);
  const load = useCallback(() => {
    getSaveLog().then(setEvents, () => setEvents([]));
  }, []);
  useEffect(load, [load]);

  return (
    <View style={screen.root}>
      <ScreenHeader title="Widgets" onBack={() => router.back()} />
      <ScrollView contentContainerStyle={screen.body}>
        <View style={screen.card}>
          <Text style={screen.title}>Widget save log</Text>
          <Text style={screen.muted}>
            The last 20 steps of saves from the quick add widget, newest first. Press and hold to copy.
          </Text>
          {!widgetsAvailable ? (
            <Text style={screen.text}>Widgets are available on Android.</Text>
          ) : events === null ? null : events.length === 0 ? (
            <Text style={screen.text}>No widget saves yet.</Text>
          ) : (
            <Text selectable style={[screen.text, { fontSize: 12 }]} testID="widget-save-log">
              {formatSaveLog(events)}
            </Text>
          )}
        </View>
        {widgetsAvailable ? <Button variant="ghost" label="Refresh" onPress={load} /> : null}
      </ScrollView>
    </View>
  );
}
