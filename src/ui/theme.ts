export const theme = {
  color: {
    bg: '#F6F5F1',
    surface: '#FFFFFF',
    ink: '#15171A',
    ink2: '#3A404A',
    muted: '#5D6470',
    line: '#ECEAE4',
    chip: '#F0EEE8',
    accent: '#1F7A4D',
    fundedBg: '#DDF3E6',
    fundedFg: '#13603A',
    underBg: '#FBEFC9',
    underFg: '#6B4F00',
    overBg: '#FBE0DE',
    overFg: '#A3261F',
  },
  radius: { sm: 10, md: 14, lg: 24 },
  space: (n: number): number => n * 4,
  font: {
    regular: 'Inter_400Regular',
    medium: 'Inter_500Medium',
    semibold: 'Inter_600SemiBold',
    bold: 'Inter_700Bold',
  },
} as const;

export type Theme = typeof theme;
