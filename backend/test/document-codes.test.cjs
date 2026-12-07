const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), ts = require('typescript');
const file = path.resolve(__dirname, '../src/common/document-codes.ts');
let rules = {};
if (fs.existsSync(file)) {
  const module = { exports: {} };
  new Function('require', 'module', 'exports', ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText)(require, module, module.exports);
  rules = module.exports;
}

const loanTx = (last, queries = []) => ({ $queryRaw: async (parts, ...values) => { const sql = parts.join('?'); queries.push({ sql, values }); return sql.includes('MAX') ? [{ last }] : [{}]; } });

test('DN requests keep their own database counter, without date or zero padding', async () => {
  const queries = [];
  const tx = { $queryRaw: async parts => { queries.push(parts.join('')); return [{ value: '1' }]; } };
  assert.equal(await rules.nextDocumentCode(tx, 'DN'), 'DN-1');
  assert.match(queries[0], /nextval\('portal_request_reference_seq'/);
  await assert.rejects(rules.nextDocumentCode(tx, 'SME'));
});

test('a loan code carries the Vietnam creation date and numbers each day from 8001', async () => {
  assert.equal(typeof rules.nextLoanCode, 'function');
  assert.equal(await rules.nextLoanCode(loanTx(null), new Date('2026-10-22T03:00:00Z')), 'SME-20261022-8001');
  assert.equal(await rules.nextLoanCode(loanTx(8003), new Date('2026-10-22T03:00:00Z')), 'SME-20261022-8004');
  assert.equal(await rules.nextLoanCode(loanTx(1), new Date('2026-10-22T03:00:00Z')), 'SME-20261022-8001');
  assert.equal(await rules.nextLoanCode(loanTx(null), new Date('2026-10-21T17:30:00Z')), 'SME-20261022-8001');
});

test('allocation locks the day before reading its largest number', async () => {
  const queries = [];
  await rules.nextLoanCode(loanTx(null, queries), new Date('2026-10-22T03:00:00Z'));
  assert.match(queries[0].sql, /pg_advisory_xact_lock/);
  assert.deepEqual(queries[0].values, ['SME-20261022-']);
  assert.match(queries[1].sql, /FROM loan_applications/);
  assert.deepEqual(queries[1].values, ['SME-20261022-%']);
});

test('database bigint identifiers never lose precision through JavaScript Number', async () => {
  assert.equal(typeof rules.nextDocumentCode, 'function');
  assert.equal(await rules.nextDocumentCode({ $queryRaw: async () => [{ value: '9007199254740993' }] }, 'DN'), 'DN-9007199254740993');
});

test('invalid or unavailable counters fail closed instead of falling back to random codes', async () => {
  assert.equal(typeof rules.nextDocumentCode, 'function');
  for (const rows of [[], [{ value: '0' }], [{ value: '01' }], [{ value: '-1' }], [{ value: '1.5' }], [{ value: 1 }]]) {
    await assert.rejects(rules.nextDocumentCode({ $queryRaw: async () => rows }, 'DN'));
  }
  const unavailable = new Error('database unavailable');
  await assert.rejects(rules.nextDocumentCode({ $queryRaw: async () => { throw unavailable; } }, 'DN'), e => e === unavailable);
  await assert.rejects(rules.nextDocumentCode({ $queryRaw: async () => [{ value: '1' }] }, 'OTHER'));
});
