import React, { useState } from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";
import type { CurrencyCode } from "../../domain/currency";
import { parseRate } from "../../domain/money";
import { effectiveRate } from "../../domain/rates";
import type { RateEntry } from "../../domain/types";
import { plainRate } from "../../platform/export";
import { Button, useReveal } from "../../ui/components";
import { theme } from "../../ui/theme";
import { useRateServices } from "../data";
import { useAction } from "../shared/useAction";
import { screen } from "./styles";

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/** 1310000 -> "1,310"; 1500500 -> "1,500.5". */
export function formatRate(rateMilli: number): string {
  const [whole, frac] = plainRate(rateMilli).split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return frac ? `${grouped}.${frac}` : grouped;
}

function updatedAt(iso: string): string {
  const d = new Date(iso);
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return `${hm}, ${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

const newest = (es: RateEntry[]) =>
  es.reduce<RateEntry | null>(
    (b, e) => (!b || e.effectiveAt >= b.effectiveAt ? e : b),
    null,
  );

/** One currency: live rate, effective rate, manual override. */
export function RateCard({
  currency,
  entries,
}: {
  currency: CurrencyCode;
  entries: RateEntry[];
}) {
  const { setManualRate, clearManualRate } = useRateServices();
  const [text, setText] = useState("");
  const [invalid, setInvalid] = useState(false);
  const { run, busy, error } = useAction();
  const { block, field } = useReveal();

  const mine = entries.filter((e) => e.currency === currency);
  const live = newest(mine.filter((e) => e.source === "live"));
  const manual = newest(
    mine.filter((e) => e.source === "manual" && !e.cleared),
  );
  const effective = effectiveRate(currency, entries);

  const save = () => {
    const milli = parseRate(text);
    setInvalid(milli === null);
    if (milli === null) return;
    void run(async () => {
      await setManualRate(currency, milli);
      setText("");
    });
  };

  return (
    <View style={screen.card}>
      <Text style={screen.title}>{currency}</Text>
      {live ? (
        <>
          <Text
            style={screen.text}
          >{`Live ${formatRate(live.rateMilli)}`}</Text>
          <Text
            style={screen.muted}
          >{`Updated ${updatedAt(live.effectiveAt)}`}</Text>
        </>
      ) : (
        <Text style={screen.muted}>No rate yet</Text>
      )}
      {manual ? (
        <View style={screen.row}>
          <Text
            style={screen.text}
          >{`Manual ${formatRate(manual.rateMilli)} in use`}</Text>
          <Button
            variant="chip"
            label="Use live rate"
            disabled={busy}
            onPress={() => void run(() => clearManualRate(currency))}
          />
        </View>
      ) : effective !== null ? (
        <Text style={screen.muted}>{`Using ${formatRate(effective)}`}</Text>
      ) : null}
      <View {...block} style={styles.entry}>
        <View style={screen.row}>
          <TextInput
            accessibilityLabel={`${currency} manual rate`}
            placeholder="Manual rate (IQD)"
            placeholderTextColor={theme.color.muted}
            keyboardType="decimal-pad"
            value={text}
            onChangeText={(t) => {
              setText(t);
              setInvalid(false);
            }}
            style={styles.input}
            {...field}
          />
          <Button
            variant="dark"
            label={`Save ${currency} rate`}
            disabled={busy}
            onPress={save}
          />
        </View>
        {invalid ? (
          <Text style={screen.error}>Enter a rate like 1310 or 1310.5</Text>
        ) : null}
        {error ? <Text style={screen.error}>{error}</Text> : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  entry: { gap: theme.space(2) },
  input: {
    flex: 1,
    minWidth: 120,
    minHeight: 44,
    borderRadius: theme.radius.sm,
    backgroundColor: theme.color.chip,
    paddingHorizontal: theme.space(3),
    fontFamily: theme.font.regular,
    fontSize: 15,
    color: theme.color.ink,
    fontVariant: ["tabular-nums"],
  },
});
