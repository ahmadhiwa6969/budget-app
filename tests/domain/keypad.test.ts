import { applyKey, keypadToMinor } from '../../src/domain/keypad';

test('000 key and limits', () => {
  expect(applyKey('12','000','IQD')).toBe('12000');
  expect(applyKey('','000','IQD')).toBe('');
  expect(applyKey('0','5','IQD')).toBe('5');
  expect(applyKey('999999999999','1','IQD')).toBe('999999999999'); // max 12 integer digits
  expect(applyKey('12','.','IQD')).toBe('12');        // IQD has no decimals
  expect(applyKey('12.34','5','USD')).toBe('12.34');  // max 2 decimals
  expect(applyKey('120','back','IQD')).toBe('12');
  expect(keypadToMinor('12.5','USD')).toBe(1250);
});
