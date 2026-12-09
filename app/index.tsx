import { type Href, Redirect } from 'expo-router';

import { routeFor, useSession } from '../src/features/session';

/** `/` has no screen of its own: send the user wherever the session says. */
export default function Index() {
  const session = useSession();
  const to = routeFor(session, []);
  return to ? <Redirect href={to as Href} /> : null; // null: budget unknown (retry screen shown)
}
