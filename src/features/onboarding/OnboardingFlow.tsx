import { useRouter } from 'expo-router';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { Budget } from '../../domain/types';
import { useSession } from '../session';
import { useDataReady, useRateServices, useRepo, useServices } from '../data';
import { AccountsStep } from './AccountsStep';
import { CategoriesStep } from './CategoriesStep';
import { completeOnboarding, type OnboardingData } from './completeOnboarding';
import { initialDraft, type OnboardingDraft } from './draft';
import { DoneStep } from './DoneStep';
import { NameStep } from './NameStep';
import { setOnboardingInProgress } from './progress';
import { needsUsdRate, RateStep } from './RateStep';
import { WelcomeStep } from './WelcomeStep';

const DATA_WAIT_MS = 10_000;

/** Publishes the loaded data layer; only rendered once it is ready. */
function DataBridge({ onData }: { onData: (d: OnboardingData | null) => void }) {
  const repo = useRepo();
  const services = useServices();
  const rateServices = useRateServices();
  useEffect(() => {
    onData({ repo, services, rateServices });
    return () => onData(null);
  }, [repo, services, rateServices, onData]);
  return null;
}

/** The first-run flow. Steps 1–5 edit a local draft; "Finish" writes it (see completeOnboarding). */
export function OnboardingFlow({ fetchFn }: { fetchFn?: typeof fetch }) {
  const session = useSession();
  const router = useRouter();
  const ready = useDataReady();
  const [step, setStep] = useState(1);
  const [draft, setDraft] = useState<OnboardingDraft>(initialDraft);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<OnboardingData | null>(null);
  const dataRef = useRef<OnboardingData | null>(null);
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const alive = useRef(true);
  const running = useRef(false);

  const onData = useCallback((d: OnboardingData | null) => {
    dataRef.current = d;
    setData(d);
  }, []);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      setOnboardingInProgress(false);
    };
  }, []);

  // Resuming after an interrupted run: the budget exists, so show its name.
  useEffect(() => {
    if (!data || !session.budgetId) return;
    data.repo.list<Budget>('budgets').then((rows) => {
      const name = rows[0]?.name;
      if (name && alive.current) setDraft((d) => (d.name === '' ? { ...d, name } : d));
    }, () => undefined);
  }, [data, session.budgetId]);

  const getData = useCallback(async (): Promise<OnboardingData> => {
    const until = Date.now() + DATA_WAIT_MS;
    while (!dataRef.current) {
      if (Date.now() > until) throw new Error("Couldn't load your new budget. Check your connection and try again.");
      await new Promise((r) => setTimeout(r, 25));
    }
    return dataRef.current;
  }, []);

  const finish = async () => {
    if (running.current) return; // a second tap before the button disables
    running.current = true;
    setBusy(true);
    setError(null);
    setOnboardingInProgress(true);
    try {
      await completeOnboarding(draft, {
        budgetId: sessionRef.current.budgetId,
        createBudget: (name) => sessionRef.current.createBudget(name),
        getData,
        fetchFn,
      });
      if (alive.current) setStep(6);
    } catch (e) {
      if (alive.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      running.current = false;
      if (alive.current) setBusy(false);
    }
  };

  const update = useCallback((fn: (d: OnboardingDraft) => OnboardingDraft) => setDraft(fn), []);
  const back = () => setStep((s) => s - 1);
  const next = () => setStep((s) => s + 1);
  const missingRate = needsUsdRate(draft) && draft.usdRateMilli === null;

  return (
    <>
      {ready ? <DataBridge onData={onData} /> : null}
      {step === 1 ? <WelcomeStep onNext={next} /> : null}
      {step === 2 ? (
        <NameStep name={draft.name} onChange={(name) => update((d) => ({ ...d, name }))} onBack={back} onNext={next} />
      ) : null}
      {step === 3 ? (
        <AccountsStep
          accounts={draft.accounts}
          onChange={(accounts) => update((d) => ({ ...d, accounts }))}
          onBack={back}
          onNext={next}
        />
      ) : null}
      {step === 4 ? (
        <CategoriesStep
          draft={draft}
          onChange={(selectedCategories) => update((d) => ({ ...d, selectedCategories }))}
          onBack={back}
          onNext={next}
        />
      ) : null}
      {step === 5 ? (
        <RateStep
          draft={draft}
          update={update}
          fetchFn={fetchFn}
          onBack={back}
          onNext={() => void finish()}
          nextLabel={busy ? 'Setting up…' : 'Finish'}
          nextDisabled={busy || missingRate}
          error={error}
        />
      ) : null}
      {step === 6 ? (
        <DoneStep
          onStart={() => {
            setOnboardingInProgress(false);
            router.replace('/(tabs)/plan');
          }}
        />
      ) : null}
    </>
  );
}
