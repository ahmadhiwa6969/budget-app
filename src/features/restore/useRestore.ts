import { useNavigation, useRoute } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { BackHandler } from 'react-native';
import { CHANGED_MEANWHILE } from '../../data/restore';
import { BackupError } from '../../domain/backup';
import { shareFile } from '../../platform/export';
import { pickBackup } from '../../platform/pickBackup';
import { listCopies, type RestoreCopy } from '../../platform/restoreCopies';
import { useIsInFront } from '../../ui/components';
import { useRestoreDeps } from '../data';
import { type PreparedRestore, prepareRestore } from './restore';
import { COPY_NOT_SHARED, COPY_UNREADABLE, failureText, FILE_UNREADABLE } from './words';

export type RestoreStep =
  | { name: 'start' }
  /** Working. While it is `locked` nothing can be tapped, and Back doesn't leave. */
  | { name: 'busy'; title: string; locked?: boolean }
  | { name: 'compare'; restore: PreparedRestore; isAsking: boolean; error: string | null }
  | { name: 'failed'; error: string; again: { label: string; go: () => void } | null }
  | { name: 'done'; restore: PreparedRestore };

/** One try, from the choice of a file to the end. A step that ends late sees that it isn't the current one any more. */
type Attempt = { text: string; restore: PreparedRestore | null };

type Routes = { index: number; routes: { key?: string; name: string }[] };
type Navigation = { getState(): Routes; reset(state: Routes): void };

/** Long enough for the phone to show what was just set, before work that may keep it from drawing. */
const PAINT_MS = 100;
const painted = () => new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, PAINT_MS)));

/** The steps of a restore (restore spec, Rulings 6 to 9). Whatever way it is left, `cancel` is called. */
export function useRestore() {
  const deps = useRestoreDeps();
  const latestDeps = useRef(deps);
  latestDeps.current = deps;
  const navigation = useNavigation<Navigation>();
  const routeKey = useRoute().key;
  const isInFront = useIsInFront();
  const [step, setStep] = useState<RestoreStep>({ name: 'start' });
  /** The phone's file picker is open, or a copy is on its way to it. */
  const [isPicking, setPicking] = useState(false);
  const [copies, setCopies] = useState<RestoreCopy[]>([]);
  const [shareError, setShareError] = useState<string | null>(null);
  const attempt = useRef<Attempt | null>(null);

  const isAtStart = step.name === 'start';
  const folder = deps?.folder;
  useEffect(() => {
    if (!isAtStart || !folder) return;
    let alive = true;
    folder()
      .then((f) => alive && setCopies(listCopies(f)))
      .catch(() => undefined); // none to offer then
    return () => {
      alive = false;
    };
  }, [isAtStart, folder]);

  /** Ends the current try. Its copy is deleted. */
  const drop = useCallback(() => {
    const dropped = attempt.current;
    attempt.current = null;
    void dropped?.restore?.cancel();
  }, []);
  useEffect(() => drop, [drop]);
  const giveUp = () => {
    drop();
    setStep({ name: 'start' });
  };

  /** Reads and checks the backup, then shows it. `error`: why it is shown again. */
  async function look(mine: Attempt, error: string | null = null): Promise<void> {
    attempt.current = mine;
    setStep({ name: 'busy', title: 'Reading the backup…' });
    await painted();
    if (attempt.current !== mine) return;
    try {
      const restore = await prepareRestore(latestDeps.current!, mine.text);
      if (attempt.current !== mine) return void restore.cancel();
      mine.restore = restore;
      setStep({ name: 'compare', restore, isAsking: false, error });
    } catch (e) {
      if (attempt.current !== mine) return;
      attempt.current = null;
      const again =
        e instanceof BackupError ? { label: 'Choose another file', go: choose } : { label: 'Try again', go: () => void look(mine) };
      setStep({ name: 'failed', error: failureText(e), again });
    }
  }

  /** `read` gives the text of a backup, or null when the owner chose none. */
  async function begin(read: (onChosen: () => Promise<void>) => Promise<string | null>, unreadable: string, again: (() => void) | null) {
    if (attempt.current || !latestDeps.current) return;
    const mine: Attempt = { text: '', restore: null };
    attempt.current = mine;
    setShareError(null);
    setPicking(true);
    let text: string | null;
    try {
      text = await read(async () => {
        if (attempt.current === mine) setStep({ name: 'busy', title: 'Reading the backup…' });
        await painted();
      });
    } catch (e) {
      if (attempt.current !== mine) return;
      attempt.current = null;
      return setStep({ name: 'failed', error: e instanceof BackupError ? e.message : unreadable, again: again && { label: 'Choose another file', go: again } });
    } finally {
      setPicking(false);
    }
    if (attempt.current !== mine) return;
    if (text === null) attempt.current = null;
    else await look(Object.assign(mine, { text }));
  }
  const choose = () => void begin(pickBackup, FILE_UNREADABLE, choose);
  const chooseCopy = (name: string) => void begin(async () => (await latestDeps.current!.folder()).read(name), COPY_UNREADABLE, null);

  /** A step after the comparison. When it fails nothing was changed, and the comparison comes back, with new numbers if they changed. */
  async function go(title: string, work: (restore: PreparedRestore, mine: Attempt) => Promise<void>, next: (restore: PreparedRestore) => RestoreStep) {
    const mine = attempt.current;
    const restore = mine?.restore;
    if (!mine || !restore || step.name !== 'compare') return;
    setStep({ name: 'busy', title });
    await painted();
    if (attempt.current !== mine) return;
    try {
      await work(restore, mine);
      if (attempt.current === mine) setStep(next(restore));
    } catch (e) {
      if (attempt.current !== mine) return;
      const error = failureText(e);
      if (error !== CHANGED_MEANWHILE) return setStep({ name: 'compare', restore, isAsking: false, error });
      mine.restore = null;
      await restore.cancel();
      if (attempt.current === mine) await look(mine, error);
    }
  }
  const save = () =>
    void go('Saving a copy of your present budget…', (r) => r.copy(), (restore) => ({ name: 'compare', restore, isAsking: true, error: null }));
  const replace = () =>
    void go(
      latestDeps.current?.sync.enabled ? 'Syncing your budget first…' : 'Replacing your budget…',
      async (r, mine) => {
        // From here on it can't be stopped, so nothing can be tapped and Back doesn't leave.
        await r.replace(async () => {
          if (attempt.current !== mine) return;
          setStep({ name: 'busy', title: 'Replacing your budget…', locked: true });
          await painted();
        });
        startAfresh();
      },
      (restore) => ({ name: 'done', restore }),
    );

  /**
   * Every other open screen may hold rows of the old budget, in a form or in its address. Only this one stays (when no link closed it
   * meanwhile), over new tabs, which begin with Plan. A route without a key is a new one; the rest of the state has to be complete, or
   * the router ignores it.
   */
  function startAfresh() {
    const state = navigation.getState();
    if (state.routes[0]?.name !== '(tabs)' && !state.routes.some((r) => r.key === routeKey)) return; // signed out
    const routes = [{ name: '(tabs)' }, ...state.routes.filter((r) => r.key === routeKey)];
    navigation.reset({ ...state, index: routes.length - 1, routes });
  }

  const isLocked = step.name === 'busy' && !!step.locked;
  /** One step back. False when there is none, so that the screen is left. */
  const back = (): boolean => {
    if (isLocked) return true;
    if (step.name === 'start' || step.name === 'done') return false;
    giveUp();
    return true;
  };
  const hardwareBack = useRef(back);
  hardwareBack.current = back;
  useEffect(() => {
    if (!isInFront) return; // Back is for the screen above
    const sub = BackHandler.addEventListener('hardwareBackPress', () => hardwareBack.current());
    return () => sub.remove();
  }, [isInFront]);

  const isSharing = useRef(false);
  async function share(name: string) {
    if (attempt.current || isSharing.current) return;
    isSharing.current = true;
    setShareError(null);
    try {
      await shareFile(name, await (await latestDeps.current!.folder()).read(name), 'application/json');
    } catch {
      setShareError(COPY_NOT_SHARED);
    } finally {
      isSharing.current = false;
    }
  }

  return { canRestore: deps !== null, step, isLocked, isPicking, copies, shareError, choose, chooseCopy, share, save, replace, giveUp, back };
}

export type Restore = ReturnType<typeof useRestore>;
