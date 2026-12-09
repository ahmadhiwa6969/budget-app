import { theme } from '../../src/ui/theme';

describe('theme', () => {
  it('theme colors match spec', () => {
    expect(theme.color.bg).toBe('#F6F5F1');
    expect(theme.color.accent).toBe('#1F7A4D');
    expect(theme.color.overFg).toBe('#A3261F');
  });
});
