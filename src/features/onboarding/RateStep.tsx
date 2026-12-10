import React, { useEffect, useState } from 'react';
import { Text, TextInput } from 'react-native';
import { parseRate } from '../../domain/money';
import { fetchLiveRates } from '../../platform/fx';
import { theme } from '../../ui/theme';
import type { OnboardingDraft } from './draft';
import { StepFrame, stepStyles } from './StepFrame';

/** rateMilli → "1310" / "1310.5" (up to 3 decimals, trailing zeros trimmed). */
export function rateToText(milli: number): string {
  const whole = Math.floor(milli / 1000);
  const frac = String(milli % 1000).padStart(3, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : String(whole);
}

export function needsUsdRate(draft: OnboardingDraft): boolean {
  return draft.accounts.some((a) => a.enabled && a.currency === 'USD' && a.startingBalance !== 0);
}

export function RateStep({
  draft,
  update,
  fetchFn,
  onBack,
  onNext,
  nextLabel,
  nextDisabled,
  error,
}: {
  draft: OnboardingDraft;
  update: (fn: (d: OnboardingDraft) => OnboardingDraft) => void;
  fetchFn?: typeof fetch;
  onBack: () => void;
  onNext: () => void;
  nextLabel: string;
  nextDisabled: boolean;
  error: string | null;
}) {
  const [text, setText] = useState(draft.usdRateMilli === null ? '' : rateToText(draft.usdRateMilli));
  const [state, setState] = useState<'loading' | 'live' | 'failed'>(draft.liveUsdRateMilli === null ? 'loading' : 'live');

  useEffect(() => {
    if (draft.liveUsdRateMilli !== null) return;
    let alive = true;
    fetchLiveRates(fetchFn).then((rates) => {
      if (!alive) return;
      const live = rates.USD ?? null;
      if (live === null) return setState('failed');
      setState('live');
      update((d) => ({ ...d, liveUsdRateMilli: live, usdRateMilli: d.usdRateMilli ?? live }));
      setText((t) => (t === '' ? rateToText(live) : t));
    });
    return () => {
      alive = false;
    };
  }, []);

  const required = needsUsdRate(draft);
  return (
    <StepFrame
      step={5}
      title="Dollar rate"
      subtitle="How many dinars one US dollar is worth today."
      onBack={onBack}
      onNext={onNext}
      nextLabel={nextLabel}
      nextDisabled={nextDisabled}
      error={error}
    >
      <TextInput
        accessibilityLabel="USD rate"
        style={stepStyles.input}
        value={text}
        keyboardType="decimal-pad"
        placeholder="1310"
        placeholderTextColor={theme.color.muted}
        onChangeText={(t) => {
          setText(t);
          const milli = parseRate(t);
          update((d) => ({ ...d, usdRateMilli: milli }));
        }}
      />
      {state === 'live' ? <Text style={stepStyles.caption}>Live rate</Text> : null}
      {state === 'failed' ? (
        <Text style={stepStyles.caption}>Couldn't load the live rate — enter today's rate</Text>
      ) : null}
      {state === 'loading' ? <Text style={stepStyles.caption}>Loading the live rate…</Text> : null}
      <Text style={stepStyles.caption}>
        {required
          ? 'Needed to count your dollar balance.'
          : 'Optional. It is only used for dollar accounts and spending.'}
      </Text>
    </StepFrame>
  );
}
