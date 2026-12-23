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
  expect(guessedName('دفع 5,000 د.ع إلى «كافيه علي» في أربيل')).toBe('كافيه علي');
  expect(guessedName('Paid IQD 5,000 at « Hiwa » now')).toBe('Hiwa');
  expect(guessedName('Paid IQD 5,000 at Ali» Sara')).toBe('Ali');
});

test('guessMessage: the place of the payment comes before "from" and "to"; the own card or account is no name', () => {
  for (const [text, name] of [
    ['Paid 5,000 IQD from your card at Carrefour Erbil', 'Carrefour Erbil'],
    ['Paid 5,000 IQD from your account at Carrefour', 'Carrefour'],
    ['Paid 5,000 IQD from Salary Card at Carrefour', 'Carrefour'],
    ['Paid 5,000 IQD from my wallet to Ali', 'Ali'],
    ['Paid 5,000 IQD from card ••••', null],
    ['Paid 5,000 IQD at Carrefour from your account', 'Carrefour'],
    ['تم خصم 12,500 د.ع من بطاقتك •••• لدى كافيه الياسمين', 'كافيه الياسمين'],
    ['تم خصم 12,500 د.ع من حسابك لدى كافيه الياسمين', 'كافيه الياسمين'],
    ['تم تحويل 12,500 د.ع من محفظتك إلى علي', 'علي'],
    ['تم خصم 12,500 د.ع من البطاقة ••••', null],
    ['12,500 د.ع لە کارتەکەت درا بۆ هیوا', 'هیوا'],
    ['12,500 د.ع لە هەژمارەکەت لەلای هیوا', 'هیوا'],
    ['12,500 د.ع لە جزدانەکەت درا', null],
    ['12,500 د.ع درا بۆ هیوا لە هەولێر', 'هیوا'],
  ])
    expect([text, guessedName(text!)]).toEqual([text, name]);
});

test('guessMessage: no name before a hidden weekday, which can be the last name', () => {
  for (const text of [
    'تم دفع 5,000 د.ع إلى علي جمعة ••/••/•••• ••:••',
    'تم دفع 5,000 د.ع إلى علي الخميس ••/••',
    '٥,٠٠٠ دینار درا بۆ علي یەک شەممە ••/••',
    'Paid IQD 5,000 to Ali Tue ••/••',
    'Paid IQD 5,000 to Ali (Tue) ••/•• from Sara',
  ])
    expect([text, guessedName(text)]).toEqual([text, null]);
  // Other hidden words and numbers after a name, and a weekday further on, leave the guess alone.
  expect(guessedName('Paid IQD 5,000 to Ali Dec ••')).toBe('Ali');
  expect(guessedName('Paid IQD 5,000 to Ali ••/•• Tue')).toBe('Ali');
  expect(guessedName('Paid IQD 5,000 to Ali on Tue ••/••')).toBe('Ali');
  expect(guessedName('Paid IQD 5,000 to Ali\nTue ••/••')).toBe('Ali');
});

test('hasStopWord: other forms and spellings of the Arabic and Kurdish words', () => {
  for (const s of [
    // Arabic: endings
    'عملية غير ناجحة', 'رصيد غير كافي', 'رصيد غير كافٍ', 'أرصدة غير كافية', 'العملية مرفوضة', 'رفضت العملية', 'تم رفضها',
    'العملية ملغاة', 'العملية ملغية', 'ألغيت العملية', 'تم إلغاؤها', 'العملية معلقة', 'لم تتمكن من الدفع',
    'لم تكتمل العملية', 'لم يكتمل الدفع', 'عملية غير مكتملة', 'تعذر الدفع', 'تعذرت العملية', 'وتعذر',
    // Arabic: attached words
    'وفشل الدفع', 'ففشل الدفع', 'وفشلت', 'ولم تتم العملية', 'فلم يتم الدفع', 'وغير ناجحة', 'ورفض', 'وإلغاء', 'بإلغاء', 'العملية المرفوضة', 'والملغاة',
    // Kurdish: endings, tenses, one or two words, and letters typed without their marks
    'ڕەتکرا', 'ڕەتکرانەوە', 'ڕەتکردنەوە', 'ڕەت کرایەوە', 'ڕەتدەکرێتەوە', 'رەت کرایەوە', 'ڕه\u200Cتکرایه\u200Cوه',
    'هەڵوەشێنرایەوە', 'هەڵدەوەشێتەوە', 'هەلوەشایەوە',
    'سەرکەوتوو نییە', 'سەرکەوتوو نیە', 'سەرکەوتو نەبوو', 'سەرکەوتوونەبوو', 'سەرنەکەوت', 'ناسەرکەوتوو', 'سەرکەوتوو نەبووە',
    'پارەدان شکستی هێنا', 'شکستی هێناوە', 'ئەنجام نەدرا', 'ئەنجامنەدراوە',
    // English
    'Reversal of', 'Cancellation', 'Payment failure', 'Denied', 'Card decline', 'Voided', 'Payment not completed',
  ])
    expect([s, hasStopWord(s)]).toEqual([s, true]);
});

test('hasStopWord: ordinary payments are not held back', () => {
  for (const s of [
    'تم دفع ٢٥٬٠٠٠ د.ع إلى متجر علي', 'شركة الغاز', 'رصيدك كاف', 'عملية ناجحة', 'تمت العملية', 'لم',
    'پارەدان سەرکەوتوو بوو', 'بە سەرکەوتوویی', '٢٥,٠٠٠ دینار نێردرا بۆ هیوا',
  ])
    expect([s, hasStopWord(s)]).toEqual([s, false]);
});

test('hasStopWord stays fast on long repetitive texts', () => {
  const start = Date.now();
  for (const part of ['و', 'ل', 'ال', 'غير ', 'لم ', 'سەرکەوتوو ', 'ڕەت ', 'فش'])
    expect(hasStopWord(part.repeat(1_000).slice(0, 1_000))).toBe(false);
  expect(Date.now() - start).toBeLessThan(1_000);
});

test('guessMessage: a payment beside a balance is not "Not a payment"', () => {
  for (const [text, action, amountIndex] of [
    ['Balance: IQD 1,250,000. Paid 5,000 IQD', 'spent', 1],
    ['Low balance alert: paid 5,000 IQD', 'spent', 0],
    ['الرصيد: 1,250,000 د.ع. تم دفع 5,000 د.ع', 'spent', 1],
    ['الرصيد 1,250,000 د.ع خصم 5,000 د.ع', 'spent', 1],
    ['باڵانس 1,250,000 دینار، ٥,٠٠٠ دینار درا', 'spent', 1],
    ['Balance IQD 1,250,000 IQD 5,000', null, 1],
    ['Low balance. IQD 5,000 at Hiwa', null, 0],
    ['Balance refund 5,000 IQD', 'refund', 0],
    // Only the balance is readable, but this still says that something was paid.
    ['Paid •••• at Hiwa. Balance: IQD 1,250,000', 'spent', null],
    ['Balance: 1,250,000', 'ignore', null],
  ] as const)
    expect([text, guessMessage(text)]).toMatchObject([text, { action, amountIndex }]);
});

test('guessMessage: attached "and", and fees', () => {
  expect(guessMessage('دفع 5,000 د.ع والرصيد 1,250,000')).toMatchObject({ action: 'spent', amountIndex: 0 });
  expect(guessMessage('الرصيد 1,250,000 د.ع وخصم 5,000 د.ع')).toMatchObject({ action: 'spent', amountIndex: 1 });
  for (const text of ['Paid •••• at Hiwa. Fee 250 IQD', 'Paid •••• at Hiwa. Fees: 250 IQD', 'دفع •••• رسوم 250 د.ع', 'دفع •••• والعمولة 250 د.ع'])
    expect([text, guessMessage(text)]).toMatchObject([text, { action: 'spent', amountIndex: null }]);
});

test('guessMessage reads words whatever their marks and letter forms', () => {
  expect(guessMessage('تمَّ دَفع 5,000 د.ع إلى علي')).toMatchObject({ action: 'spent' });
  expect(guessedName('تم دفع 5,000 د.ع إلى علي')).toBe('علي');
});

test('a guessed name in Arabic follows the order of the text and stops at a number', () => {
  // On screen, 24 stands between النور and Center: Latin letters and digits run left to right inside the line.
  const text = 'تم دفع 75,000 د.ع إلى متجر النور Center 24 للأجهزة الكهربائية في بغداد';
  const tokens = captureTokens(text);
  const { name } = guessMessage(text);
  expect(nameText(text, tokens, name!)).toBe('متجر النور Center');
  expect(text.indexOf('متجر النور Center 24')).toBeGreaterThan(0);
  expect(tokens[name!.to + 1].kind).toBe('number');
});
