import { type Href, Link } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';

import { Button, KeyboardScrollView, KeyboardSpace } from '../ui/components';
import { theme } from '../ui/theme';
import { NOT_CONFIGURED, useSession } from './session';

/** Shared Paper-styled email/password form for the sign-in and sign-up screens. */
export function AuthForm({
  title,
  submitLabel,
  onSubmit,
  switchText,
  switchHref,
}: {
  title: string;
  submitLabel: string;
  /** Returns an info message to show (e.g. "check your email"), or nothing. */
  onSubmit(email: string, password: string): Promise<string | void>;
  switchText: string;
  switchHref: Href;
}) {
  const { cloud, signInWithGoogle } = useSession();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  async function run(fn: () => Promise<string | void>) {
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      const msg = await fn();
      if (msg) setInfo(msg);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const disabled = busy || !cloud;
  return (
    <KeyboardSpace style={styles.root}>
      <KeyboardScrollView contentContainerStyle={styles.content} alwaysBounceVertical={false}>
        <View style={styles.card}>
          <Text style={styles.title}>{title}</Text>
          {!cloud ? <Text style={styles.notice}>{NOT_CONFIGURED}</Text> : null}
          <TextInput
            style={styles.input}
            placeholder="Email"
            placeholderTextColor={theme.color.muted}
            autoCapitalize="none"
            autoComplete="email"
            keyboardType="email-address"
            value={email}
            onChangeText={setEmail}
            editable={!disabled}
          />
          <TextInput
            style={styles.input}
            placeholder="Password"
            placeholderTextColor={theme.color.muted}
            secureTextEntry
            value={password}
            onChangeText={setPassword}
            editable={!disabled}
          />
          {error ? <Text style={styles.error}>{error}</Text> : null}
          {info ? <Text style={styles.info}>{info}</Text> : null}
          <Button label={submitLabel} disabled={disabled || !email || !password} onPress={() => void run(() => onSubmit(email, password))} />
          <Button variant="chip" label="Continue with Google" disabled={disabled} onPress={() => void run(signInWithGoogle)} />
          <Link href={switchHref} replace style={styles.link}>
            {switchText}
          </Link>
        </View>
      </KeyboardScrollView>
    </KeyboardSpace>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.color.bg },
  content: { flexGrow: 1, justifyContent: 'center', padding: theme.space(4) },
  card: {
    backgroundColor: theme.color.surface,
    borderRadius: theme.radius.lg,
    borderWidth: 1,
    borderColor: theme.color.line,
    padding: theme.space(6),
    gap: theme.space(3),
    width: '100%',
    maxWidth: 420,
    alignSelf: 'center',
  },
  title: { fontFamily: theme.font.bold, fontSize: 24, color: theme.color.ink, marginBottom: theme.space(1) },
  notice: {
    fontFamily: theme.font.medium,
    fontSize: 14,
    color: theme.color.underFg,
    backgroundColor: theme.color.underBg,
    borderRadius: theme.radius.sm,
    padding: theme.space(3),
  },
  input: {
    minHeight: 48,
    borderRadius: theme.radius.md,
    backgroundColor: theme.color.chip,
    paddingHorizontal: theme.space(4),
    fontFamily: theme.font.regular,
    fontSize: 15,
    color: theme.color.ink,
  },
  error: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.overFg },
  info: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.fundedFg },
  link: {
    fontFamily: theme.font.medium,
    fontSize: 14,
    color: theme.color.accent,
    textAlign: 'center',
    paddingVertical: theme.space(3),
    minHeight: 44,
  },
});
