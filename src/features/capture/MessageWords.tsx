import React, { useMemo, useRef } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { tapName } from '../../domain/capture/pickName';
import { captureTokens } from '../../domain/capture/text';
import type { NameRange } from '../../domain/capture/types';
import { theme } from '../../ui/theme';
import { messageDirection } from './bidi';

/** A second tap on the same word within this time is the end of a double tap, not a wish to clear it. */
const DOUBLE_TAP_MS = 350;

/** The parts of a line: a word that can be tapped has the index of its token. */
type Part = { text: string; token: number | null; isChosen: boolean };

/** The message by its lines, each cut into its words and what is between them. */
function linesOf(text: string, name: NameRange | null, canPick: boolean): Part[][] {
  const tokens = captureTokens(text);
  const chosen = name && canPick ? { start: tokens[name.from].start, end: tokens[name.to].end } : null;
  const partOf = (start: number, end: number, token: number | null): Part => ({
    text: text.slice(start, end),
    token,
    isChosen: chosen !== null && start >= chosen.start && end <= chosen.end,
  });
  return [...text.matchAll(/[^\r\n\v\f\u0085\u2028\u2029]+/g)].map((line) => {
    const lineEnd = line.index + line[0].length;
    const parts: Part[] = [];
    let at = line.index;
    tokens.forEach((t, i) => {
      if (t.kind === 'newline' || t.start < at || t.end > lineEnd) return;
      if (t.start > at) parts.push(partOf(at, t.start, null));
      parts.push(partOf(t.start, t.end, canPick && tapName(tokens, name, i) !== undefined ? i : null));
      at = t.end;
    });
    if (at < lineEnd) parts.push(partOf(at, lineEnd, null));
    return parts;
  });
}

/**
 * The whole message. While `onName` is given, its words can be tapped to choose the name. Every line is a text of its
 * own, so that each starts at the side of its own language.
 */
export function MessageWords({ text, name, onName }: { text: string; name: NameRange | null; onName: ((name: NameRange | null) => void) | null }) {
  const last = useRef({ token: -1, at: 0 });
  const canPick = onName !== null;
  const lines = useMemo(() => linesOf(text, name, canPick), [text, name, canPick]);
  const tap = (token: number) => {
    const passed = Date.now() - last.current.at;
    if (last.current.token === token && passed >= 0 && passed < DOUBLE_TAP_MS) return;
    last.current = { token, at: Date.now() };
    const next = tapName(captureTokens(text), name, token);
    if (next !== undefined) onName?.(next);
  };
  return (
    <View>
      {lines.map((parts, i) => (
        <Text
          key={i}
          testID={`message-line-${i}`}
          selectable={false}
          style={[styles.line, canPick && styles.tappable, messageDirection(parts.map((p) => p.text).join(''))]}
        >
          {parts.map((p, j) =>
            p.token === null ? (
              <Text key={j} style={p.isChosen && styles.chosen}>
                {p.text}
              </Text>
            ) : (
              // Only a link inside a text can be reached one by one with TalkBack.
              <Text key={j} accessibilityRole="link" onPress={() => tap(p.token!)} style={[styles.word, p.isChosen && styles.chosen]}>
                {p.text}
              </Text>
            ),
          )}
          {/* A line that is one link from end to end would lose it for TalkBack. */}
          {canPick ? ' ' : null}
        </Text>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  line: { fontFamily: theme.font.regular, fontSize: 16, lineHeight: 24, color: theme.color.ink },
  // Tall lines, so that a finger finds its word.
  tappable: { lineHeight: 40 },
  word: { textDecorationLine: 'underline', textDecorationStyle: 'dotted', textDecorationColor: theme.color.muted },
  chosen: { fontFamily: theme.font.semibold, backgroundColor: theme.color.fundedBg, color: theme.color.fundedFg },
});
