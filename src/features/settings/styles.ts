import { StyleSheet } from "react-native";
import { theme } from "../../ui/theme";

/** Shared by the settings stack screens. */
export const screen = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.color.bg },
  body: { padding: theme.space(4), gap: theme.space(4) },
  card: {
    backgroundColor: theme.color.surface,
    borderRadius: theme.radius.md,
    borderWidth: 1,
    borderColor: theme.color.line,
    padding: theme.space(4),
    gap: theme.space(2),
  },
  title: {
    fontFamily: theme.font.semibold,
    fontSize: 16,
    color: theme.color.ink,
  },
  text: {
    fontFamily: theme.font.regular,
    fontSize: 14,
    color: theme.color.ink2,
  },
  muted: {
    fontFamily: theme.font.regular,
    fontSize: 13,
    color: theme.color.muted,
  },
  error: {
    fontFamily: theme.font.regular,
    fontSize: 13,
    color: theme.color.overFg,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.space(2),
    flexWrap: "wrap",
  },
});
