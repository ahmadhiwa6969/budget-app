import Feather from "@expo/vector-icons/Feather";
import { type Href, useFocusEffect, useRouter } from "expo-router";
import React, { useCallback, useState } from "react";
import { Platform, ScrollView, StyleSheet, Text, View } from "react-native";
import { Button, ListRow, Sheet, useTipStore } from "../../ui/components";
import { readAppearanceChoice } from "../../ui/appearanceStore";
import { theme } from "../../ui/theme";
import { useSyncStatus } from "../data";
import { UnsyncedChangesError, useSession } from "../session";
import { APPEARANCE_LABELS } from "./AppearanceScreen";

function syncLine(
  sync: ReturnType<typeof useSyncStatus>,
  cloud: boolean,
): string {
  if (!cloud) return "Local only — cloud sync isn’t set up";
  if (!sync.enabled) return "Saved to the cloud"; // web works online against the server
  switch (sync.status) {
    case "syncing":
      return "Syncing…";
    case "offline":
      return "Offline — changes will sync when you’re back online";
    case "error":
      return "Sync problem — will retry";
    default:
      return sync.lastSyncedAt
        ? `Synced at ${new Date(sync.lastSyncedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
        : "Not synced yet";
  }
}

/** Decorative row icon, hidden from screen readers so the row's name is just its title. */
const icon = (name: React.ComponentProps<typeof Feather>["name"]) => (
  <View
    accessibilityElementsHidden
    importantForAccessibility="no-hide-descendants"
  >
    <Feather name={name} size={20} color={theme.color.ink2} />
  </View>
);

function Group({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <>
      <Text style={styles.groupTitle}>{title}</Text>
      <View style={styles.card}>{children}</View>
    </>
  );
}

export function MoreScreen() {
  const session = useSession();
  const sync = useSyncStatus();
  const router = useRouter();
  const tips = useTipStore();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tipsMessage, setTipsMessage] = useState<string | null>(null);
  // Appearance is pushed on the root Stack, so a choice made there without a reload must be re-read here.
  const [appearance, setAppearance] = useState(readAppearanceChoice);
  useFocusEffect(useCallback(() => setAppearance(readAppearanceChoice()), []));
  const goto = (href: string) => router.push(href as Href); // settings routes are not in the typed table yet

  async function signOut(force: boolean) {
    setBusy(true);
    setError(null);
    try {
      await session.signOut({ force });
    } catch (e) {
      if (e instanceof UnsyncedChangesError) setConfirm(true);
      else setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function showTipsAgain() {
    setTipsMessage(null);
    try {
      await tips.clear?.("tip:");
      setTipsMessage("Tips will show again.");
    } catch (e) {
      setTipsMessage(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <ScrollView
      style={styles.root}
      contentContainerStyle={{
        paddingTop: theme.space(4),
        paddingBottom: theme.space(8),
      }}
    >
      <Text style={styles.heading}>More</Text>
      <Group title="Budget">
        <ListRow
          title="Search"
          right={icon("search")}
          onPress={() => goto("/search")}
        />
        <ListRow
          title="Categories"
          right={icon("tag")}
          onPress={() => goto("/categories")}
        />
        <ListRow
          title="Favourites"
          subtitle="Payments you add often"
          right={icon("star")}
          onPress={() => goto("/settings/favourites")}
        />
        <ListRow
          title="Rates"
          right={icon("trending-up")}
          onPress={() => goto("/settings/rates")}
        />
      </Group>
      <Group title="Appearance">
        <ListRow
          title="Appearance"
          subtitle={APPEARANCE_LABELS[appearance]}
          right={icon("moon")}
          onPress={() => goto("/settings/appearance")}
        />
      </Group>
      {Platform.OS !== "web" ? (
        <Group title="Security">
          <ListRow
            title="Security"
            subtitle="App lock"
            right={icon("lock")}
            onPress={() => goto("/settings/security")}
          />
        </Group>
      ) : null}
      {Platform.OS === "android" ? (
        <Group title="Widgets">
          <ListRow
            title="Widgets"
            subtitle="Widget save log"
            right={icon("grid")}
            onPress={() => goto("/settings/widgets")}
          />
        </Group>
      ) : null}
      {Platform.OS === "android" ? (
        <Group title="Payment capture">
          <ListRow
            title="Payment capture"
            subtitle="Read payments from your bank apps"
            right={icon("bell")}
            onPress={() => goto("/settings/capture")}
          />
        </Group>
      ) : null}
      <Group title="Data">
        <ListRow
          title="Export"
          subtitle="JSON backup or CSV of transactions"
          right={icon("download")}
          onPress={() => goto("/settings/export")}
        />
        <ListRow
          title="Import from Money Lover"
          subtitle="Transactions from a Money Lover CSV"
          right={icon("upload")}
          onPress={() => goto("/settings/import")}
        />
      </Group>
      <Group title="Help">
        <ListRow
          title="Show tips again"
          right={icon("help-circle")}
          onPress={() => void showTipsAgain()}
        />
      </Group>
      {tipsMessage ? <Text style={styles.note}>{tipsMessage}</Text> : null}
      <Group title="Account">
        <ListRow
          title="Account"
          subtitle={session.user?.email ?? "This device"}
        />
        <ListRow title="Sync" subtitle={syncLine(sync, session.cloud)} />
      </Group>
      {session.cloud ? (
        <View style={styles.actions}>
          <Button
            variant="chip"
            label="Sign out"
            disabled={busy}
            onPress={() => void signOut(false)}
          />
          {error ? <Text style={styles.error}>{error}</Text> : null}
        </View>
      ) : null}
      <Sheet visible={confirm} onClose={() => setConfirm(false)}>
        <Text style={styles.sheetText}>
          You have changes that haven't synced. Sign out and lose them?
        </Text>
        <View style={styles.sheetButtons}>
          <Button
            variant="dark"
            label="Sign out and lose changes"
            onPress={() => {
              setConfirm(false);
              void signOut(true);
            }}
          />
          <Button
            variant="ghost"
            label="Cancel"
            onPress={() => setConfirm(false)}
          />
        </View>
      </Sheet>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.color.bg },
  heading: {
    fontFamily: theme.font.bold,
    fontSize: 28,
    color: theme.color.ink,
    paddingHorizontal: theme.space(4),
    marginBottom: theme.space(2),
  },
  groupTitle: {
    fontFamily: theme.font.semibold,
    fontSize: 13,
    color: theme.color.muted,
    paddingHorizontal: theme.space(5),
    marginTop: theme.space(4),
    marginBottom: theme.space(2),
  },
  card: {
    marginHorizontal: theme.space(4),
    borderRadius: theme.radius.md,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: theme.color.line,
  },
  note: {
    fontFamily: theme.font.regular,
    fontSize: 13,
    color: theme.color.ink2,
    paddingHorizontal: theme.space(5),
    marginTop: theme.space(2),
  },
  actions: { margin: theme.space(4), gap: theme.space(2) },
  error: {
    fontFamily: theme.font.regular,
    fontSize: 13,
    color: theme.color.overFg,
  },
  sheetText: {
    fontFamily: theme.font.medium,
    fontSize: 16,
    color: theme.color.ink,
    marginBottom: theme.space(4),
  },
  sheetButtons: { gap: theme.space(2) },
});
