/** RFC 4180: quote fields containing a comma, quote or line break; double inner quotes. */
export function csvField(v: string): string {
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

export type CsvRecord = { line: number; fields: string[] };
type Separator = ',' | ';' | '\t';

/**
 * Separator of a delimited text file. An Excel `sep=X` first line names it (and is to be skipped);
 * else the most frequent of `,` `;` tab outside quotes on the header line wins, ties preferring
 * `;`, then `,`, then tab.
 */
export function detectSeparator(text: string): { sep: Separator; skipFirstLine: boolean } {
  const t = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const hint = /^sep=(.)\r?(?:\n|$)/i.exec(t);
  if (hint && (hint[1] === ',' || hint[1] === ';' || hint[1] === '\t')) return { sep: hint[1], skipFirstLine: true };
  let i = hint ? hint[0].length : 0;
  while (t[i] === '\r' || t[i] === '\n') i++; // the header is the first non-empty line
  const counts: Record<Separator, number> = { ';': 0, ',': 0, '\t': 0 };
  let quoted = false;
  for (; i < t.length; i++) {
    const ch = t[i];
    if (ch === '"') quoted = !quoted;
    else if (!quoted && (ch === '\n' || ch === '\r')) break;
    else if (!quoted && (ch === ',' || ch === ';' || ch === '\t')) counts[ch]++;
  }
  let sep: Separator = ';';
  for (const s of [',', '\t'] as const) if (counts[s] > counts[sep]) sep = s;
  return { sep, skipFirstLine: !!hint };
}

/**
 * RFC 4180 records. Quoted fields may hold separators, doubled quotes and line breaks (a CRLF
 * inside quotes becomes LF). `line` is the 1-based physical line a record starts on; empty lines
 * are skipped. A leading BOM is ignored.
 */
export function parseCsv(text: string, sep: string, skipFirstLine = false): CsvRecord[] {
  const records: CsvRecord[] = [];
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  let line = 1;
  const newline = () => {
    if (text[i] === '\r' && text[i + 1] === '\n') i++;
    i++;
    line++;
  };
  if (skipFirstLine) {
    while (i < text.length && text[i] !== '\n' && text[i] !== '\r') i++;
    if (i < text.length) newline();
  }
  while (i < text.length) {
    const startLine = line;
    const fields: string[] = [];
    let field = '';
    let atEnd = false;
    while (!atEnd) {
      if (text[i] === '"' && field === '') {
        // Quoted field; anything between the closing quote and the next separator is kept as is.
        i++;
        for (;;) {
          if (i >= text.length) break;
          const ch = text[i];
          if (ch === '"') {
            if (text[i + 1] === '"') {
              field += '"';
              i += 2;
              continue;
            }
            i++;
            break;
          }
          if (ch === '\r' || ch === '\n') {
            field += '\n';
            newline();
            continue;
          }
          field += ch;
          i++;
        }
      }
      while (i < text.length && text[i] !== sep && text[i] !== '\n' && text[i] !== '\r') field += text[i++];
      fields.push(field);
      field = '';
      if (i >= text.length) atEnd = true;
      else if (text[i] === sep) i++;
      else {
        newline();
        atEnd = true;
      }
    }
    if (!(fields.length === 1 && fields[0] === '')) records.push({ line: startLine, fields });
  }
  return records;
}
