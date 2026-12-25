import { useSession } from './session';
import { StatusScreen, type StatusAction } from './StatusScreen';

/** A step of the session failed. */
export function SessionError() {
  const { error, retrySession, canLeavePhotos, leavePhotos } = useSession();
  const actions: StatusAction[] = [{ label: 'Retry', onPress: () => void retrySession() }];
  if (canLeavePhotos) actions.push({ label: 'Go on', variant: 'ghost', onPress: () => void leavePhotos() });
  return <StatusScreen title="Something went wrong" body={error ?? undefined} actions={actions} />;
}
