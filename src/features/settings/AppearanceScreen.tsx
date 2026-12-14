import Feather from "@expo/vector-icons/Feather";
import { useRouter } from "expo-router";
import React, { useState } from "react";
import { Appearance, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { reloadApp } from "../../platform/reload";
import { activeScheme, needsReload } from "../../ui/appearance";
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

/** More → Appearance: follow the phone, or force light or dark. A different palette needs a reload. */
export function AppearanceScreen() {
  const router = useRouter();
  const [choice, setChoice] = useState<AppearanceChoice>(readAppearanceChoice);
  const [message, setMessage] = useState<string | null>(null);

  async function choose(next: AppearanceChoice) {
    if (next === choice) return;
    setMessage(null);
    writeAppearanceChoice(next);
    setChoice(next);
    if (!needsReload(next, activeScheme(), Appearance.getColorScheme())) return;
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
                <Text style={screen.muted}>Follows your phone's dark theme setting.</Text>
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
