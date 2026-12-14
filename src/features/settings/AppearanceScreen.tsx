import Feather from "@expo/vector-icons/Feather";
import { useRouter } from "expo-router";
import React, { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { reloadApp } from "../../platform/reload";
import { activeScheme, applyNativeScheme, needsReload } from "../../ui/appearance";
import {
  type AppearanceChoice,
  readAppearanceChoice,
  writeAppearanceChoice,
} from "../../ui/appearanceStore";
import { theme } from "../../ui/theme";
import { ScreenHeader } from "../categories/ScreenHeader";
import { screen } from "./styles";

export const APPEARANCE_LABELS: Record<AppearanceChoice, string> = {
  system: "System",
  light: "Light",
  dark: "Dark",
};
const CHOICES: AppearanceChoice[] = ["system", "light", "dark"];

/**
 * More → Appearance: follow the phone, or force light or dark. The native theme switches at once;
 * a different palette (or a move to System, whose scheme can't be read while forced) reloads.
 */
export function AppearanceScreen() {
  const router = useRouter();
  const [choice, setChoice] = useState<AppearanceChoice>(readAppearanceChoice);
  const [message, setMessage] = useState<string | null>(null);

  async function choose(next: AppearanceChoice) {
    if (next === choice) return;
    setMessage(null);
    writeAppearanceChoice(next);
    setChoice(next);
    // Before the reload, so the restarted bundle reads the phone's real scheme under System.
    applyNativeScheme(next, next === "system" ? activeScheme() : next);
    if (!needsReload(next, activeScheme())) return;
    try {
      await reloadApp();
    } catch {
      setMessage("Restart Budget to apply");
    }
  }

  return (
    <View style={screen.root}>
      <ScreenHeader title="Appearance" onBack={() => router.back()} />
      <ScrollView contentContainerStyle={screen.body}>
        <View style={screen.card}>
          {CHOICES.map((c) => (
            <View key={c}>
              <Pressable
                accessibilityRole="radio"
                accessibilityState={{ checked: choice === c }}
                aria-checked={choice === c}
                accessibilityLabel={APPEARANCE_LABELS[c]}
                style={styles.row}
                onPress={() => void choose(c)}
              >
                <Text style={screen.title}>{APPEARANCE_LABELS[c]}</Text>
                {choice === c ? <Feather name="check" size={20} color={theme.color.accent} /> : null}
              </Pressable>
              {c === "system" ? (
                <Text style={screen.muted}>
                  Follows your phone's dark theme setting. A change on your phone applies the next
                  time Budget starts.
                </Text>
              ) : null}
            </View>
          ))}
        </View>
        {message ? <Text style={screen.text}>{message}</Text> : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
});
