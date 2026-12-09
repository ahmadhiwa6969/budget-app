import { type Href, Redirect } from 'expo-router';

/**
 * Target of the Google OAuth deep link (budgetapp://auth?code=…). The code is consumed by
 * WebBrowser.openAuthSessionAsync in the session; if the router also receives the link, go home.
 */
export default function AuthRedirect() {
  return <Redirect href={'/' as Href} />;
}
