import * as fs from 'fs';
import * as path from 'path';

const root = path.join(__dirname, '../..');
const LITERAL = /#[0-9A-Fa-f]{3,8}\b|rgba?\(/;

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return walk(p);
    return /\.(ts|tsx)$/.test(e.name) ? [p] : [];
  });
}

test('no colour literals outside theme.ts', () => {
  const themeFile = path.join(root, 'src/ui/theme.ts');
  const hits: string[] = [];
  for (const file of [...walk(path.join(root, 'src')), ...walk(path.join(root, 'app'))]) {
    if (file === themeFile) continue;
    fs.readFileSync(file, 'utf8')
      .split('\n')
      .forEach((line, i) => {
        if (LITERAL.test(line)) hits.push(`${path.relative(root, file)}:${i + 1}`);
      });
  }
  expect(hits).toEqual([]);
});
