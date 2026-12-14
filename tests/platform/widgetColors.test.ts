// Widget colours live in resources (values / values-night); no literals in layouts, drawables or Kotlin.
import fs from 'fs';
import path from 'path';

const MOD = path.join(__dirname, '../../modules/budget-widgets/android/src/main');
const RES = path.join(MOD, 'res');
const KT = path.join(MOD, 'java/app/budget/widgets');

const LIGHT = {
  budget_widget_surface: '#FFFFFF',
  budget_widget_ink: '#15171A',
  budget_widget_muted: '#5D6470',
  budget_widget_chip: '#F0EEE8',
  budget_widget_line: '#ECEAE4',
  budget_widget_accent: '#1F7A4D',
  budget_widget_accent_pressed: '#18603C',
  budget_widget_on_accent: '#FFFFFF',
  budget_widget_on_ink: '#FFFFFF',
  budget_widget_dot_base: '#FFFFFF',
};
const DARK = {
  budget_widget_surface: '#1B1D20',
  budget_widget_ink: '#ECEDEF',
  budget_widget_muted: '#9BA2AC',
  budget_widget_chip: '#25282C',
  budget_widget_line: '#2B2E33',
  budget_widget_accent: '#3DB57A',
  budget_widget_accent_pressed: '#2F9A64',
  budget_widget_on_accent: '#111214',
  budget_widget_on_ink: '#1B1D20',
  budget_widget_dot_base: '#FFFFFF',
};

function parse(file: string): Record<string, string> {
  const text = fs.readFileSync(path.join(RES, file), 'utf8');
  const out: Record<string, string> = {};
  for (const m of text.matchAll(/<color name="(\w+)">(#\w+)<\/color>/g)) out[m[1]] = m[2];
  return out;
}
const files = (dir: string, ext: string) =>
  fs.readdirSync(dir).filter((f) => f.endsWith(ext)).map((f) => path.join(dir, f));

describe('widget colour resources', () => {
  test("day colours are today's", () => {
    expect(parse('values/colors.xml')).toEqual(LIGHT);
  });

  test('night colours are the dark palette', () => {
    const night = parse('values-night/colors.xml');
    expect(night).toEqual(DARK);
    expect(Object.keys(night).sort()).toEqual(Object.keys(parse('values/colors.xml')).sort());
  });

  test('no colour literals in widget resources', () => {
    const list = [
      ...files(path.join(RES, 'layout'), '.xml'),
      ...files(path.join(RES, 'drawable'), '.xml').filter((f) => !f.endsWith('budget_widget_notification.xml')),
      ...files(path.join(RES, 'color'), '.xml'),
      path.join(RES, 'values/budget_widgets_styles.xml'),
      path.join(RES, 'values-night/budget_widgets_styles.xml'),
    ];
    const offenders = list.filter((f) => /#[0-9A-Fa-f]{3,8}\b/.test(fs.readFileSync(f, 'utf8')));
    expect(offenders.map((f) => path.relative(RES, f))).toEqual([]);
  });

  test('no colour literals in Kotlin', () => {
    const kt = files(KT, '.kt');
    expect(kt.filter((f) => /0x[Ff]{2}[0-9A-Fa-f]{6}/.test(fs.readFileSync(f, 'utf8')))).toEqual([]);
    const parsers = kt.filter((f) => fs.readFileSync(f, 'utf8').includes('Color.parseColor'));
    expect(parsers.map((f) => path.basename(f))).toEqual(['CategoryDot.kt']);
  });

  test('dialog style has a night variant', () => {
    const style = (f: string) => fs.readFileSync(path.join(RES, f), 'utf8').match(/<style name="BudgetWidgetDialog" parent="([^"]+)"/)?.[1];
    expect(style('values/budget_widgets_styles.xml')).toBe('@android:style/Theme.DeviceDefault.Light.Dialog');
    expect(style('values-night/budget_widgets_styles.xml')).toBe('@android:style/Theme.DeviceDefault.Dialog');
  });
});
