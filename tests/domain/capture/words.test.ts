// Every sample text in this file is invented. None of them shows how a real payment app writes.
import { captureTokens, nameText } from '../../../src/domain/capture/text';
import { guessMessage, hasStopWord } from '../../../src/domain/capture/words';

const PAID = 'Payment\nYou paid IQD 25,000 at Hiwa Market. Ref ••••••••';
const hiwa = { from: 6, to: 7 };

const guessedName = (text: string) => {
  const { name } = guessMessage(text);
  return name && nameText(text, captureTokens(text), name);
};

test('hasStopWord', () => {
  for (const s of ['Payment of IQD 5,000 declined', 'Transfer failed', 'لم تتم العملية', 'فشل الدفع', 'پارەدان ڕەتکرایەوە', 'Request for 5,000 IQD'])
    expect(hasStopWord(s)).toBe(true);
  expect(hasStopWord(PAID)).toBe(false);
});

test('hasStopWord sees a word joined to symbols, and only whole words', () => {
  for (const s of ['❌Declined', 'Payment/failed', 'DECLINED!', 'غير\nناجح', 'سەرکەوتوو نەبوو', 'سەرکەوتوو\u200Cنەبوو', 'إلغاء', 'هەڵوەشایەوە'])
    expect(hasStopWord(s)).toBe(true);
  for (const s of ['Pendington Cafe', 'requester', 'سەرکەوتوو']) expect(hasStopWord(s)).toBe(false);
});

test('guessMessage prefills, or says it does not know', () => {
  expect(guessMessage(PAID)).toEqual({ action: 'spent', amountIndex: 0, name: hiwa });
  expect(guessMessage('Spent 25,000 IQD. Balance: IQD 1,250,000')).toEqual({ action: 'spent', amountIndex: 0, name: null });
  expect(guessMessage('You received 50,000 IQD from Ali')).toEqual({ action: 'money_in', amountIndex: 0, name: { from: 4, to: 4 } });
  expect(guessMessage('Refund of 5,000 IQD')).toEqual({ action: 'refund', amountIndex: 0, name: null });
  expect(guessMessage('Balance: 1,250,000')).toEqual({ action: 'ignore', amountIndex: null, name: null });
  expect(guessMessage('Fee 250 IQD, total 25,250 IQD')).toEqual({ action: null, amountIndex: null, name: null });
});

test('guessMessage: direction words', () => {
  const action = (text: string) => guessMessage(text).action;
  expect(action('Payment refunded 5,000 IQD')).toBe('refund');
  expect(action('Payment received 5,000 IQD')).toBeNull();
  expect(action('تم دفع ٢٥٬٠٠٠ د.ع')).toBe('spent');
  expect(action('کڕین ٢٥,٠٠٠ دینار')).toBe('spent');
  expect(action('إيداع 25,000 د.ع')).toBe('money_in');
  expect(action('٢٥,٠٠٠ دینار وەرگیرا')).toBe('money_in');
  expect(action('استرداد 25,000 د.ع')).toBe('refund');
  expect(action('Prepaid 5,000 IQD')).toBeNull();
});

test('guessMessage: only amounts right after a balance word are set aside', () => {
  expect(guessMessage('Paid 5,000 IQD\nBalance is now IQD 10,000').amountIndex).toBe(0);
  expect(guessMessage('Balance\nPaid 5,000 IQD').amountIndex).toBe(0);
  expect(guessMessage('Balance after you have paid 5,000 IQD').amountIndex).toBe(0);
  expect(guessMessage('رصيدك 5,000 د.ع')).toMatchObject({ action: 'ignore', amountIndex: null });
});

test('guessMessage: where a name ends', () => {
  expect(guessedName('Paid IQD 5,000 at One Two Three Four Five')).toBe('One Two Three Four');
  expect(guessedName('Paid IQD 5,000 to Ali on ••/••')).toBe('Ali');
  expect(guessedName('Paid IQD 5,000 to Ali •••• now')).toBe('Ali');
  expect(guessedName('Paid at Ali 5,000 IQD')).toBe('Ali');
  expect(guessedName('Paid IQD 5,000 to Ali\nThank you')).toBe('Ali');
  expect(guessedName('Paid IQD 5,000 to Ali, thank you')).toBe('Ali');
  expect(guessedName('Paid IQD 5,000 from •••• at Hiwa')).toBe('Hiwa');
  expect(guessedName('تم دفع 5,000 د.ع إلى متجر علي في أربيل')).toBe('متجر علي');
  expect(guessedName('٥,٠٠٠ دینار درا بۆ هیوا')).toBe('هیوا');
  expect(guessedName('Paid IQD 5,000')).toBeNull();
});
