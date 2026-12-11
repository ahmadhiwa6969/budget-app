import { clearAll } from '../../platform/widgets';
import { bumpSnapshotGeneration, registerLiveTarget } from './liveTarget';

/** Every transition to "no signed-in user": stale publishes are dropped, the live target is gone, widgets are emptied. */
export async function clearWidgets(): Promise<void> {
  bumpSnapshotGeneration();
  registerLiveTarget(null);
  await clearAll().catch((e) => console.warn('Could not clear widgets:', e));
}
