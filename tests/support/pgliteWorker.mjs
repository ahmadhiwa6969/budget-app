// Runs PGlite in a real Node worker thread: PGlite's loader relies on dynamic import() and
// import.meta, which Jest's module VM does not support. See tests/support/pglite.ts.
import { parentPort } from 'node:worker_threads';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();

parentPort.on('message', async ({ id, method, sql, params }) => {
  try {
    const result =
      method === 'exec' ? await db.exec(sql) : await db.query(sql, params ?? []);
    parentPort.postMessage({ id, result: method === 'exec' ? null : { rows: result.rows } });
  } catch (e) {
    parentPort.postMessage({ id, error: e instanceof Error ? e.message : String(e) });
  }
});
