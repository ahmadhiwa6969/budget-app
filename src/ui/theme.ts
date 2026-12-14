export type ColorToken =
  | 'bg'
  | 'surface'
  | 'ink'
  | 'ink2'
  | 'muted'
  | 'line'
  | 'chip'
  | 'accent'
  | 'fundedBg'
  | 'fundedFg'
  | 'underBg'
  | 'underFg'
  | 'overBg'
  | 'overFg'
  | 'onAccent'
  | 'onSwatch'
  | 'scrim'
  | 'switchThumb'
  | 'switchTrackOff'
  | 'hero'
  | 'onHero'
  | 'onHeroMuted'
  | 'heroButton'
  | 'heroButtonFg'
  | 'barNeutral';

export type Palette = Record<ColorToken, string>;

export const lightPalette: Readonly<Palette> = {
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
  onAccent: '#FFFFFF',
  onSwatch: '#FFFFFF',
  scrim: 'rgba(21,23,26,0.4)',
  // The tokens below equal the colour each screen used before dark mode, so Light is unchanged.
  switchThumb: '#FFFFFF',
  switchTrackOff: '#ECEAE4',
  /** Ready to Assign banner and the Accounts total card. */
  hero: '#15171A',
  onHero: '#FFFFFF',
  onHeroMuted: '#ECEAE4',
  heroButton: '#FFFFFF',
  heroButtonFg: '#15171A',
  /** Neutral chart bars (Reports spending). */
  barNeutral: '#15171A',
};

export const darkPalette: Readonly<Palette> = {
  bg: '#111214',
  surface: '#1B1D20',
  ink: '#ECEDEF',
  ink2: '#C7CBD1',
  muted: '#9BA2AC',
  line: '#2B2E33',
  chip: '#25282C',
  accent: '#3DB57A',
  fundedBg: '#163A2A',
  fundedFg: '#86DDAE',
  underBg: '#3A3014',
  underFg: '#F1CD6E',
  overBg: '#41201D',
  overFg: '#FF8F85',
  onAccent: '#111214',
  onSwatch: '#FFFFFF',
  scrim: 'rgba(0,0,0,0.6)',
  switchThumb: '#C7CBD1',
  switchTrackOff: '#4A4F57',
  // A raised card rather than an inverted bright slab.
  hero: '#2A2D32',
  onHero: '#ECEDEF',
  onHeroMuted: '#9BA2AC',
  heroButton: '#3DB57A',
  heroButtonFg: '#111214',
  barNeutral: '#C7CBD1',
};

/**
 * `color` is mutated in place by `applyAppearance` (before any screen module evaluates its
 * StyleSheet), so every `theme.color.x` read sees the active palette.
 */
export const theme = {
  color: { ...lightPalette } as Palette,
  /** Swatches offered for a category's colour; each reads as a dot or icon tint on white. */
  categoryColors: [
    '#1F7A4D',
    '#2A6FB0',
    '#1B7F86',
    '#A86A00',
    '#C2561A',
    '#B3372F',
    '#7A4FA8',
    '#4F5B6B',
  ] as readonly string[],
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
