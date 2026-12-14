import { useRouter } from "expo-router";
import React, { useEffect, useState } from "react";
import { Platform, ScrollView, Switch, Text, View } from "react-native";
import { getSetting, setSetting } from "../../data/sqliteRepository";
import { LOCK_ENABLED_KEY, LOCK_TIMEOUT_KEY } from "../../platform/appLock";
import { republishWidgets } from "../widgets/publish";
import { KEY_WIDGET_AMOUNTS } from "../widgets/types";
import { Chip } from "../../ui/components";
import { switchColors } from "../../ui/switchColors";
import { ScreenHeader } from "../categories/ScreenHeader";
import { useSessionInternals } from "../session";
import { screen } from "./styles";

const DEFAULT_TIMEOUT_SEC = 60; // same default as useAppLock
const TIMEOUTS = [
  { label: "Immediately", sec: 0 },
  { label: "1 min", sec: 60 },
  { label: "5 min", sec: 300 },
];

/** App lock settings. useAppLock reads these keys each time it decides, so changes apply at once. */
export function SecurityScreen() {
  const router = useRouter();
  const { db } = useSessionInternals();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [widgetAmounts, setWidgetAmounts] = useState(true); // absent = on
  const [timeoutSec, setTimeoutSec] = useState(DEFAULT_TIMEOUT_SEC);
  const [error, setError] = useState<string | null>(null);
  const available = Platform.OS !== "web" && !!db;

  useEffect(() => {
    if (!db || Platform.OS === "web") return;
    let alive = true;
    (async () => {
      const e = await getSetting(db, LOCK_ENABLED_KEY);
      const t = Number(
        (await getSetting(db, LOCK_TIMEOUT_KEY)) ?? DEFAULT_TIMEOUT_SEC,
      );
      const w = await getSetting(db, KEY_WIDGET_AMOUNTS);
      if (!alive) return;
      setWidgetAmounts(w !== "0");
      setEnabled((e ?? "true") === "true");
      if (Number.isFinite(t) && TIMEOUTS.some((o) => o.sec === t))
        setTimeoutSec(t);
    })().catch(
      (e) => alive && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      alive = false;
    };
  }, [db]);

  const save = async (key: string, value: string, apply: () => void) => {
    if (!db) return;
    setError(null);
    try {
      await setSetting(db, key, value);
      apply();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <View style={screen.root}>
      <ScreenHeader title="Security" onBack={() => router.back()} />
      <ScrollView contentContainerStyle={screen.body}>
        {Platform.OS === "web" ? (
          <Text style={screen.text}>App lock is available on Android.</Text>
        ) : available && enabled !== null ? (
          <>
            <View
              style={[
                screen.card,
                screen.row,
                { justifyContent: "space-between", flexWrap: "nowrap" },
              ]}
            >
              <View style={{ flex: 1 }}>
                <Text style={screen.title}>App lock</Text>
                <Text style={screen.muted}>
                  Ask for your fingerprint, face or device PIN to open Budget.
                </Text>
              </View>
              <Switch
                accessibilityLabel="App lock"
                value={enabled}
                {...switchColors({ trackOn: true })}
                onValueChange={(v) =>
                  void save(LOCK_ENABLED_KEY, String(v), () => setEnabled(v))
                }
              />
            </View>
            <View style={screen.card}>
              <Text style={screen.title}>Lock after leaving the app</Text>
              <View style={screen.row}>
                {TIMEOUTS.map((o) => (
                  <Chip
                    key={o.sec}
                    label={o.label}
                    selected={timeoutSec === o.sec}
                    onPress={() =>
                      void save(LOCK_TIMEOUT_KEY, String(o.sec), () =>
                        setTimeoutSec(o.sec),
                      )
                    }
                  />
                ))}
              </View>
            </View>
            <View
              style={[
                screen.card,
                screen.row,
                { justifyContent: "space-between", flexWrap: "nowrap" },
              ]}
            >
              <View style={{ flex: 1 }}>
                <Text style={screen.title}>Show amounts on widgets</Text>
                <Text style={screen.muted}>
                  Show balances and Ready to Assign on your home screen.
                </Text>
              </View>
              <Switch
                accessibilityLabel="Show amounts on widgets"
                value={widgetAmounts}
                {...switchColors({ trackOn: true })}
                onValueChange={(v) =>
                  void save(KEY_WIDGET_AMOUNTS, v ? "1" : "0", () => {
                    setWidgetAmounts(v);
                    // The home screen must stop (or start) showing amounts now, not at the next data change.
                    republishWidgets().catch((e) =>
                      console.warn("Widgets: could not publish the snapshot:", e),
                    );
                  })
                }
              />
            </View>
            {error ? <Text style={screen.error}>{error}</Text> : null}
          </>
        ) : null}
      </ScrollView>
    </View>
  );
}
