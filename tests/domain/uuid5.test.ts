import { uuidv5 } from '../../src/domain/uuid5';
import { SCHEDULE_NAMESPACE } from '../../src/domain/schedule';

test('RFC 4122 vector', () => {
  expect(uuidv5('www.example.com', '6ba7b810-9dad-11d1-80b4-00c04fd430c8')).toBe('2ed6657d-e927-568b-95e1-2665a8aea6a2');
});

test('non-ASCII names hash their UTF-8 bytes', () => {
  const id = uuidv5('إيجار', SCHEDULE_NAMESPACE);
  expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  // Python: uuid.uuid5(uuid.UUID(SCHEDULE_NAMESPACE), 'إيجار')
  expect(id).toBe('9d134be7-fd73-5a9d-a9e6-a4659fbfbda2');
});

test('accepts an upper-case namespace', () => {
  expect(uuidv5('www.example.com', '6BA7B810-9DAD-11D1-80B4-00C04FD430C8')).toBe('2ed6657d-e927-568b-95e1-2665a8aea6a2');
});

test('multi-block names and 4-byte UTF-8 characters', () => {
  // Python: uuid.uuid5(uuid.UUID(SCHEDULE_NAMESPACE), name)
  const name = 'a-long-schedule-identifier-0123456789abcdef-0123456789abcdef|2026-12-14|to 😀';
  expect(uuidv5(name, SCHEDULE_NAMESPACE)).toBe('c99615c6-d919-5158-b1f5-f839290f19c9');
});
