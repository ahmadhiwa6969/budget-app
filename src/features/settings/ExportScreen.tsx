import { useRouter } from "expo-router";
import React, { useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { isTooBigToRestore } from "../../domain/backup";
import {
  csvFileName,
  exportJson,
  exportTransactionsCsv,
  jsonFileName,
  shareFile,
} from "../../platform/export";
import { Button } from "../../ui/components";
import { ScreenHeader } from "../categories/ScreenHeader";
import { useRepo } from "../data";
import { RestoreCards } from "../restore/RestoreCards";
import { RestoreSteps } from "../restore/RestoreSteps";
import { useRestore } from "../restore/useRestore";
import { useAction } from "../shared/useAction";
import { screen } from "./styles";

export function ExportScreen() {
  const router = useRouter();
  const repo = useRepo();
  const { run, busy, error } = useAction();
  const [done, setDone] = useState<string | null>(null);
  /** The last backup can't be restored. */
  const [isTooBig, setTooBig] = useState(false);
  const restore = useRestore();
  const isWaiting = busy || restore.isPicking;

  const go = (build: () => Promise<[string, string, string]>) => {
    setDone(null);
    setTooBig(false);
    void run(async () => {
      const [name, content, mime] = await build();
      await shareFile(name, content, mime);
      setDone(`Exported ${name}`);
      setTooBig(mime === "application/json" && isTooBigToRestore(content));
    });
  };

  if (restore.step.name !== "start") return <RestoreSteps restore={restore} />;
  return (
    <View style={screen.root}>
      <ScreenHeader title="Backup and export" onBack={() => router.back()} />
      <ScrollView contentContainerStyle={screen.body}>
        <View style={screen.card}>
          <Text style={screen.title}>Whole budget</Text>
          <Text style={screen.muted}>
            Every account, category, transaction, assignment and rate as one
            JSON file. Photos of receipts aren&apos;t in it: they show again
            after a restore only where they still exist.
          </Text>
          <Button
            variant="dark"
            label="Export budget (JSON)"
            disabled={isWaiting}
            onPress={() =>
              go(async () => [
                jsonFileName(),
                await exportJson(repo),
                "application/json",
              ])
            }
          />
        </View>
        <View style={screen.card}>
          <Text style={screen.title}>Transactions</Text>
          <Text style={screen.muted}>
            One line per transaction (splits expanded) for spreadsheets.
          </Text>
          <Button
            variant="dark"
            label="Export all transactions as CSV"
            disabled={isWaiting}
            onPress={() =>
              go(async () => [
                csvFileName(),
                await exportTransactionsCsv(repo),
                "text/csv",
              ])
            }
          />
        </View>
        {done ? <Text style={screen.text}>{done}</Text> : null}
        {isTooBig ? (
          <Text style={screen.error}>
            This backup is over 50 MB, so Budget can&apos;t restore it.
          </Text>
        ) : null}
        {error ? <Text style={screen.error}>{error}</Text> : null}
        <RestoreCards restore={restore} disabled={busy} />
      </ScrollView>
    </View>
  );
}
