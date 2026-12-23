import { useRouter } from "expo-router";
import React from "react";
import { Text } from "react-native";
import type { CurrencyCode } from "../../domain/currency";
import type { Account, RateEntry } from "../../domain/types";
import { Button, KeyboardScrollView, KeyboardSpace } from "../../ui/components";
import { ScreenHeader } from "../categories/ScreenHeader";
import { useRateServices } from "../data";
import { useAction } from "../shared/useAction";
import { useRows } from "../shared/useRows";
import { RateCard } from "./RateCard";
import { screen } from "./styles";

/** Foreign currencies in use: every non-IQD account currency, and USD always. */
function currenciesInUse(accounts: Account[]): CurrencyCode[] {
  const set = new Set<CurrencyCode>(["USD"]);
  for (const a of accounts) if (a.currency !== "IQD") set.add(a.currency);
  return [...set].sort();
}

export function RatesScreen() {
  const router = useRouter();
  const { refreshRates } = useRateServices();
  const accounts = useRows<Account>("accounts");
  const rates = useRows<RateEntry>("rates");
  const { run, busy, error } = useAction();

  return (
    <KeyboardSpace style={screen.root}>
      <ScreenHeader title="Rates" onBack={() => router.back()} />
      <KeyboardScrollView contentContainerStyle={screen.body}>
        <Text style={screen.muted}>
          IQD per 1 unit of each currency. A manual rate overrides the live one.
        </Text>
        {accounts && rates
          ? currenciesInUse(accounts).map((c) => (
              <RateCard key={c} currency={c} entries={rates} />
            ))
          : null}
        <Button
          variant="chip"
          label="Refresh now"
          disabled={busy}
          onPress={() => void run(() => refreshRates())}
        />
        {error ? <Text style={screen.error}>{error}</Text> : null}
      </KeyboardScrollView>
    </KeyboardSpace>
  );
}
