import { darkPalette, lightPalette, theme } from '../../src/ui/theme';

function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe('palettes', () => {
  test("light palette is today's colours", () => {
    expect(lightPalette).toEqual({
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
      switchThumb: '#FFFFFF',
      switchTrackOff: '#ECEAE4',
      hero: '#15171A',
      onHero: '#FFFFFF',
      onHeroMuted: '#ECEAE4',
      heroButton: '#FFFFFF',
      heroButtonFg: '#15171A',
      barNeutral: '#15171A',
    });
  });

  test('dark palette is the spec table', () => {
    expect(darkPalette).toEqual({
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
      hero: '#2A2D32',
      onHero: '#ECEDEF',
      onHeroMuted: '#9BA2AC',
      heroButton: '#3DB57A',
      heroButtonFg: '#111214',
      barNeutral: '#C7CBD1',
    });
  });

  test('theme.color starts as light', () => {
    expect(theme.color).toEqual(lightPalette);
  });

  test('dark text contrast >= 4.5', () => {
    const d = darkPalette;
    const fgs = [d.ink, d.ink2, d.muted, d.accent, d.fundedFg, d.underFg, d.overFg];
    const bgs = [d.bg, d.surface, d.chip];
    for (const fg of fgs) for (const bg of bgs) expect(contrast(fg, bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(d.fundedFg, d.fundedBg)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(d.underFg, d.underBg)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(d.overFg, d.overBg)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(d.onAccent, d.accent)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(d.surface, d.ink)).toBeGreaterThanOrEqual(4.5);
  });

  test('dark hero card, button, bars and switches are legible', () => {
    const d = darkPalette;
    expect(contrast(d.onHero, d.hero)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(d.onHeroMuted, d.hero)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(d.heroButtonFg, d.heroButton)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(d.overFg, d.overBg)).toBeGreaterThanOrEqual(4.5); // the over-assigned banner
    // Non-text shapes: >= 3:1 against what they sit on.
    expect(contrast(d.heroButton, d.hero)).toBeGreaterThanOrEqual(3);
    expect(contrast(d.barNeutral, d.surface)).toBeGreaterThanOrEqual(3);
    expect(contrast(d.switchThumb, d.switchTrackOff)).toBeGreaterThanOrEqual(3);
    expect(contrast(d.switchTrackOff, d.surface)).toBeGreaterThanOrEqual(1.8);
    expect(contrast(d.switchThumb, d.surface)).toBeGreaterThanOrEqual(3);
  });

  test('hero tokens are today\'s light colours', () => {
    const l = lightPalette;
    expect([l.hero, l.onHero, l.onHeroMuted, l.heroButton, l.heroButtonFg, l.barNeutral]).toEqual([
      l.ink, l.surface, l.line, l.surface, l.ink, l.ink,
    ]);
    expect([l.switchThumb, l.switchTrackOff]).toEqual([l.surface, l.line]);
  });
});
