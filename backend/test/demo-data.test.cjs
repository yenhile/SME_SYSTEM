const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const demo = require('../scripts/demo-data.cjs');

const read = file => fs.readFileSync(path.resolve(__dirname, '..', file), 'utf8');

test('a demo tax code looks like a real 10-digit one and starts with the reserved prefix', () => {
  assert.equal(demo.demoTaxCode(100001), '0000100001');
  assert.match(demo.demoTaxCode(100200), /^00\d{8}$/);
});

test('numbering continues after the largest demo tax code and ignores real and legacy ones', () => {
  assert.equal(demo.lastDemoTaxSequence([]), 100000);
  assert.equal(demo.lastDemoTaxSequence(['0000100007', '0000100003', '0314567890', 'DEMO100900']), 100007);
});

test('demo companies are the legacy DEMO codes, or the reserved prefix together with the simulated address', () => {
  assert.deepEqual(demo.demoCompanyWhere, { OR: [
    { taxCode: { startsWith: 'DEMO' } },
    { taxCode: { startsWith: '00' }, address: { contains: 'đường mô phỏng' } },
  ] });
});

test('demo loans take their code from the shared allocator, in creation date order', () => {
  const seed = read('scripts/seed-demo.cjs');
  assert.match(seed, /nextLoanCode\(db, tl\.start\)/);
  assert.doesNotMatch(seed, /`SME-\$\{/);
  assert.match(seed, /sort\(\(a, b\) => a\.tl\.start - b\.tl\.start\)/);
  assert.match(seed, /demoTaxCode\(/);
  assert.doesNotMatch(seed, /taxCode: \{ startsWith: 'DEMO' \}/);
  assert.match(read('scripts/demo-status.cjs'), /company: demoCompanyWhere/);
});

test('the base seed numbers its sample loan within its creation day', () => {
  const seed = read('prisma/seed.js');
  assert.match(seed, /SME-20260901-\$\{last \+ 1\}/);
  assert.doesNotMatch(seed, /loan_application_code_seq/);
});
