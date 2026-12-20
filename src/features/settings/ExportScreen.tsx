import { useRouter } from "expo-router";
import React, { useState } from "react";
import { ScrollView, Text, View } from "react-native";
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
import { useAction } from "../shared/useAction";
import { screen } from "./styles";

export function ExportScreen() {
  const router = useRouter();
  const repo = useRepo();
  const { run, busy, error } = useAction();
  const [done, setDone] = useState<string | null>(null);

  const go = (build: () => Promise<[string, string, string]>) => {
    setDone(null);
    void run(async () => {
      const [name, content, mime] = await build();
      await shareFile(name, content, mime);
      setDone(`Exported ${name}`);
    });
  };

  return (
    <View style={screen.root}>
      <ScreenHeader title="Export" onBack={() => router.back()} />
      <ScrollView contentContainerStyle={screen.body}>
        <View style={screen.card}>
          <Text style={screen.title}>Whole budget</Text>
          <Text style={screen.muted}>
            Every account, category, transaction, assignment and rate as one
            JSON file.
          </Text>
          <Button
            variant="dark"
            label="Export budget (JSON)"
            disabled={busy}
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
            disabled={busy}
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
        {error ? <Text style={screen.error}>{error}</Text> : null}
      </ScrollView>
    </View>
  );
}
