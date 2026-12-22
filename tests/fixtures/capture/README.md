# Capture fixtures

Every text here so far is **invented**. None of them shows how FIB, FastPay, SuperQi or any other app writes.

- `gate-vector-readings.json`: how the kept texts of `../capture-gate-vectors.json` are read. When a kept vector
  changes, check its amounts by hand and change its line here.
- One file per app parser, once there are real messages. There are none yet, so `APP_PARSERS` is empty.

## Adding a real sample

1. Take the notification's title and text, joined by a line break.
2. **First replace private details**: other names, amounts and references of the same form (as many words, digits and
   separators). Keep every other word, sign, symbol and line break as it is.
3. Write the text as the app stores it: digits outside the money amounts are `•`.
4. Add a row to the app's file, a JSON array:

   ```
   { "source": "user", "text": "…", "expected": { "action": "spent", "amountIndex": 0, "name": { "from": 6, "to": 7 } } }
   ```

   - `source` is `user` for a real message with its details replaced, `invented` for anything made up.
   - `expected` is what the parser returns: which amount, and the first and last token of the name (see
     `captureTokens`). It is `null` when the parser should not read the message.
5. A parser in `src/domain/capture/parsers/` names this file as its `fixture`. A test refuses a parser without a
   `user` row, or one that reads a row wrongly.
