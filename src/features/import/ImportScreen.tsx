import { useRouter } from 'expo-router';
import React, { useEffect, useRef, useState } from 'react';
import { BackHandler, ScrollView, Text, View } from 'react-native';
import type { ImportResult } from '../../data/importServices';
import { formatMoney } from '../../domain/money';
import { suggestMapping, type CategoryTarget, type ImportMapping, type WalletTarget } from '../../domain/importPlan';
import { MlFormatError, parseMoneyLover, type MlFile } from '../../domain/moneyLover';
import { decodeBytes } from '../../domain/textDecode';
import type { Account, Category, CategoryGroup, RateEntry } from '../../domain/types';
import { FILE_TOO_BIG, MAX_IMPORT_BYTES, pickFile } from '../../platform/pickFile';
import { Button } from '../../ui/components';
import { ScreenHeader } from '../categories/ScreenHeader';
import { useRepo, useServices, useSyncStatus } from '../data';
import { searchHref } from '../search/SearchScreen';
import { screen } from '../settings/styles';
import { useRows } from '../shared/useRows';
import { CategoryStep } from './CategoryStep';
import { count, longDate, plural } from './format';
import { syncBeforeImport } from './syncFirst';
import { missingRate, rateMessage, WalletStep } from './WalletStep';

type Step = 'pick' | 'preview' | 'wallets' | 'categories' | 'importing' | 'done';
const PREVIOUS: Partial<Record<Step, Step>> = { preview: 'pick', wallets: 'preview', categories: 'wallets', importing: 'categories' };
const BAD_ROWS_SHOWN = 50;

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** More → Data → Import from Money Lover (spec Rulings 18–37): Pick → Preview → Wallets → Categories → Importing → Done. */
export function ImportScreen() {
  const router = useRouter();
  const repo = useRepo();
  const services = useServices();
  const sync = useSyncStatus();
  const accounts = useRows<Account>('accounts');
  const categories = useRows<Category>('categories');
  const groups = useRows<CategoryGroup>('category_groups');
  const rates = useRows<RateEntry>('rates');

  const [step, setStep] = useState<Step>('pick');
  const [fileName, setFileName] = useState('');
  const [file, setFile] = useState<MlFile | null>(null);
  const [mapping, setMapping] = useState<ImportMapping | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [running, setRunning] = useState(false);
  /** A pick or read is in progress: a second tap would make the native picker throw. */
  const [reading, setReading] = useState(false);
  const [progress, setProgress] = useState<{ written: number; total: number } | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const locked = syncing || running;

  const go = (next: Step) => {
    setError(null);
    setStep(next);
  };
  const back = () => {
    if (locked) return;
    const prev = PREVIOUS[step];
    if (prev) go(prev);
    else router.back();
  };

  // The Android back button follows the header back: one step back through the wizard, nothing while
  // syncing first or writing, and the system back (leave the screen) only from Pick and Done.
  const hardwareBack = useRef<() => boolean>(() => false);
  hardwareBack.current = () => {
    if (locked) return true;
    const prev = PREVIOUS[step];
    if (!prev) return false;
    go(prev);
    return true;
  };
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => hardwareBack.current());
    return () => sub.remove();
  }, []);

  async function choose() {
    if (reading) return;
    setError(null);
    setReading(true);
    try {
      const picked = await pickFile();
      if (!picked) return;
      if (picked.bytes.length > MAX_IMPORT_BYTES) throw new Error(FILE_TOO_BIG);
      const { text, encoding } = decodeBytes(picked.bytes);
      const parsed = parseMoneyLover(text, encoding);
      const [accs, cats] = await Promise.all([repo.list<Account>('accounts'), repo.list<Category>('categories')]);
      setFile(parsed);
      setFileName(picked.name);
      setMapping(suggestMapping(parsed, accs, cats));
      go('preview');
    } catch (e) {
      setError(e instanceof MlFormatError ? e.message : message(e));
    } finally {
      setReading(false);
    }
  }

  async function runImport() {
    if (!file || !mapping || locked) return;
    setError(null);
    setSyncing(true);
    try {
      await syncBeforeImport(sync);
    } catch (e) {
      setError(message(e));
      return;
    } finally {
      setSyncing(false);
    }
    setStep('importing');
    setRunning(true);
    setProgress(null);
    try {
      const r = await services.runImport(file, mapping, { onProgress: (written, total) => setProgress({ written, total }) });
      setResult(r);
      setStep('done');
    } catch (e) {
      setError(message(e));
    } finally {
      setRunning(false);
    }
  }

  const setWallet = (wallet: string, target: WalletTarget) =>
    setMapping((m) => (m ? { ...m, wallets: { ...m.wallets, [wallet]: target } } : m));
  const setCategory = (name: string, target: CategoryTarget) =>
    setMapping((m) => (m ? { ...m, categories: { ...m.categories, [name]: target } } : m));
  const setKeep = (keepBalances: boolean) => setMapping((m) => (m ? { ...m, keepBalances } : m));

  const errorLine = error ? <Text style={screen.error}>{error}</Text> : null;
  let body: React.ReactNode = null;

  if (step === 'pick' || !file || !mapping) {
    body = (
      <View style={screen.card}>
        <Text style={screen.text}>
          Export your transactions from Money Lover as a CSV file, then choose it here. You can check everything
          before anything is saved, and importing the same file again never adds duplicates.
        </Text>
        <Button
          variant="dark"
          label={reading ? 'Reading file…' : 'Choose a Money Lover CSV'}
          disabled={reading}
          onPress={() => void choose()}
        />
        {errorLine}
      </View>
    );
  } else if (step === 'preview') {
    const bad = file.bad;
    body = (
      <>
        <View testID="import-preview" style={screen.card}>
          <Text style={screen.title}>{fileName}</Text>
          {file.encoding === 'windows-1256' ? <Text style={screen.muted}>Read as Arabic (Windows) text</Text> : null}
          <Text style={screen.text}>{`${count(file.rows.length + bad.length)} rows read · ${count(file.rows.length)} to import`}</Text>
          {file.firstDate && file.lastDate ? (
            <Text style={screen.text}>{`${longDate(file.firstDate)} – ${longDate(file.lastDate)}`}</Text>
          ) : null}
          {file.wallets.map((w) => (
            <Text key={w.name} style={screen.text}>
              {`${w.name} · ${w.currency} · ${plural(w.rows, 'row', 'rows')} · ${formatMoney(w.net, w.currency, { withCode: true })}`}
            </Text>
          ))}
          {file.rows.length === 0 ? <Text style={screen.error}>This file has no rows that can be imported.</Text> : null}
        </View>
        {bad.length > 0 ? (
          <View testID="import-bad-rows" style={screen.card}>
            <Text style={screen.title}>{`${plural(bad.length, 'bad row', 'bad rows')} will be skipped`}</Text>
            {bad.slice(0, BAD_ROWS_SHOWN).map((b) => (
              <Text key={`${b.line}:${b.reason}`} style={screen.muted}>{`Line ${b.line}: ${b.reason}`}</Text>
            ))}
            {bad.length > BAD_ROWS_SHOWN ? <Text style={screen.muted}>{`and ${count(bad.length - BAD_ROWS_SHOWN)} more`}</Text> : null}
          </View>
        ) : null}
        <Button label="Continue" disabled={file.rows.length === 0} onPress={() => go('wallets')} />
      </>
    );
  } else if (step === 'wallets') {
    const missing = rates ? missingRate(file, rates) : null;
    body = (
      <>
        <WalletStep file={file} mapping={mapping} accounts={accounts ?? []} onChange={setWallet} />
        {missing ? <Text style={screen.error}>{rateMessage(missing)}</Text> : null}
        <Button label="Continue" disabled={!rates || missing !== null} onPress={() => go('categories')} />
      </>
    );
  } else if (step === 'categories') {
    body = (
      <>
        <CategoryStep
          file={file}
          mapping={mapping}
          categories={categories ?? []}
          groups={groups ?? []}
          onChange={setCategory}
          onKeepBalances={setKeep}
          disabled={locked}
        />
        {syncing ? <Text style={screen.text}>Syncing first…</Text> : null}
        {errorLine}
        <Button
          label={`Import ${plural(file.rows.length, 'transaction', 'transactions')}`}
          disabled={locked}
          onPress={() => void runImport()}
        />
      </>
    );
  } else if (step === 'importing') {
    body = (
      <View testID="import-progress" style={screen.card}>
        <Text style={screen.title}>
          {progress ? `Importing… ${count(progress.written)} of ${count(progress.total)}` : 'Importing…'}
        </Text>
        {running ? <Text style={screen.muted}>Keep the app open until the import finishes.</Text> : null}
        {errorLine}
      </View>
    );
  } else if (result) {
    body = (
      <>
        <View testID="import-done" style={screen.card}>
          <Text style={screen.title}>
            {`Imported ${plural(result.imported, 'transaction', 'transactions')} (${plural(result.bad, 'bad row', 'bad rows')} skipped, ${count(result.alreadyImported)} already imported).`}
          </Text>
          <Text style={screen.text}>
            Ready to Assign now includes this month's imported spending, which was never budgeted. Assign it or cover it
            as usual.
          </Text>
        </View>
        {file.firstDate && file.lastDate ? (
          <Button
            variant="chip"
            label="Search imported"
            onPress={() => router.push(searchHref({ from: file.firstDate!, to: file.lastDate! }))}
          />
        ) : null}
        <Button label="Done" onPress={() => router.back()} />
      </>
    );
  }

  return (
    <View style={screen.root}>
      <ScreenHeader title="Import from Money Lover" onBack={back} backDisabled={locked} />
      <ScrollView contentContainerStyle={screen.body} keyboardShouldPersistTaps="handled">
        {body}
      </ScrollView>
    </View>
  );
}
