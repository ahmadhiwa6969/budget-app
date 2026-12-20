import { detectSeparator, parseCsv } from '../../src/domain/csv';

test('parseCsv: quotes, doubled quotes, embedded separators and newlines, physical line numbers', () => {
  expect(parseCsv('a,b\r\n"x, y","say ""hi"""\n"l1\nl2",z\n\nlast,1', ',')).toEqual([
    { line: 1, fields: ['a', 'b'] }, { line: 2, fields: ['x, y', 'say "hi"'] }, { line: 3, fields: ['l1\nl2', 'z'] }, { line: 6, fields: ['last', '1'] },
  ]);
});
test('detectSeparator', () => {
  expect(detectSeparator('"Id";"Date";"Amount"\n')).toEqual({ sep: ';', skipFirstLine: false });
  expect(detectSeparator('Date,Amount\n')).toEqual({ sep: ',', skipFirstLine: false });
  expect(detectSeparator('Date\tAmount\n')).toEqual({ sep: '\t', skipFirstLine: false });
  expect(detectSeparator('sep=;\nDate,Amount;x\n')).toEqual({ sep: ';', skipFirstLine: true });
  expect(detectSeparator('Date;Amount,x\n')).toEqual({ sep: ';', skipFirstLine: false }); // tie prefers ';'
});
test('parseCsv: an unclosed quote flags its record, reads its line unquoted and resumes on the next line', () => {
  expect(parseCsv('a,b\n1,"x,y\n2,z\n', ',')).toEqual([
    { line: 1, fields: ['a', 'b'] }, { line: 2, fields: ['1', '"x', 'y'], unclosedQuote: true }, { line: 3, fields: ['2', 'z'] },
  ]);
  expect(parseCsv('"a', ',')).toEqual([{ line: 1, fields: ['"a'], unclosedQuote: true }]);
});
