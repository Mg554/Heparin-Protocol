import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { calculate, formatNote, collectFieldIssues, compareDoubleCheck, SAMPLE_WINDOW } from '../heparin.mjs';

const now = new Date('2026-03-04T12:30:00Z');
const base = {
  mode: 'start', protocol: 'vte', safety: 'clear', confirm: true, basis: 'actual',
  weight: '70', container: 'bag', totalUnits: '25000', finalVolume: '500', ceiling: '2000',
};
const tit = { ...base, mode: 'titrate', assay: 'aptt', current: '1000', lab: '60', collected: '2026-03-04T09:00' };
const run = (input, overrides = {}) => calculate({ ...input, ...overrides }, now);

test('monitoring samples age out, and the warning window precedes the refusal', () => {
  const fresh = run(tit, { collected: '2026-03-04T09:00' });   // 210 minutes
  assert.deepEqual([fresh.ok, fresh.sampleAgeMinutes, fresh.staleSample], [true, 210, false]);

  const stale = run(tit, { collected: '2026-03-04T07:00' });   // 330 minutes
  assert.deepEqual([stale.ok, stale.sampleAgeMinutes, stale.staleSample], [true, 330, true]);
  assert.match(formatNote(stale), /outside the sample freshness window/);

  const expired = run(tit, { collected: '2026-03-04T06:29' }); // 361 minutes
  assert.deepEqual([expired.ok, expired.code, expired.field], [false, 'sampleExpired', 'collected']);
  assert.equal('doseRate' in expired, false);

  const exact = run(tit, { collected: '2026-03-04T06:30' });   // exactly 360 minutes
  assert.equal(exact.ok, true, 'the boundary minute is still accepted');
  assert.equal(exact.sampleAgeMinutes, SAMPLE_WINDOW.maxAgeMinutes);
});

test('the note shows local time beside UTC without replacing it', () => {
  const note = formatNote(run(tit, { timezone: 'Asia/Hebron' }));
  assert.match(note, /Sample time \(UTC\): 2026-03-04T09:00:00\.000Z/);
  assert.match(note, /Asia\/Hebron/);
  assert.doesNotMatch(formatNote(run(tit)), /\(.*Asia/);
});

test('an independent re-entry must match before a dose is shown', () => {
  const verified = {
    doubleCheck: true, verifyWeight: '70.00', verifyTotalUnits: '25000',
    verifyFinalVolume: '500', verifyLab: '60', verifyCurrent: '1000',
  };
  const ok = run(tit, verified);
  assert.deepEqual([ok.ok, ok.doubleChecked], [true, true]);
  assert.match(formatNote(ok), /Independent re-entry check: values matched/);

  const transposed = run(tit, { ...verified, verifyWeight: '07' });
  assert.deepEqual([transposed.ok, transposed.code, transposed.field], [false, 'doubleCheckMismatch', 'weight']);
  assert.equal('doseRate' in transposed, false);

  const blank = run(tit, { ...verified, verifyTotalUnits: '' });
  assert.equal(blank.code, 'doubleCheckMismatch');

  const several = compareDoubleCheck({ ...tit, ...verified, verifyLab: '6', verifyCurrent: '100' });
  assert.deepEqual(several.fields, ['lab', 'current']);

  // Unchecked means not used, and never silently passes.
  assert.deepEqual(compareDoubleCheck(tit), { ok: true, used: false, fields: [] });
  assert.equal(run(base, { doubleCheck: true, verifyWeight: '70', verifyTotalUnits: '25000', verifyFinalVolume: '500' }).doubleChecked, true);
});

test('field issues list every malformed entry, and none when the form is clean', () => {
  assert.deepEqual(collectFieldIssues(base), []);
  assert.deepEqual(collectFieldIssues(tit), []);
  const issues = collectFieldIssues({ ...tit, weight: '1e2', finalVolume: '1,25', lab: '9.99' });
  assert.deepEqual(issues.map((i) => i.field), ['weight', 'finalVolume', 'lab']);
  // Initiation does not ask for a lab or a running rate, so neither is reported.
  assert.deepEqual(collectFieldIssues({ ...base, lab: 'nonsense', current: 'nonsense' }), []);
});

test('every field issue corresponds to a real refusal from the engine', () => {
  for (const [field, value] of [['weight', '1e2'], ['totalUnits', '25000.5'], ['finalVolume', '2.001'], ['ceiling', ''], ['lab', '9.99'], ['current', '0']]) {
    const input = { ...tit, [field]: value };
    const result = run(input);
    assert.equal(result.ok, false, `${field} must be refused`);
    assert.ok(collectFieldIssues(input).some((i) => i.field === field), `${field} must appear in the summary`);
  }
});

test('safety stops still run before any data-entry complaint', () => {
  const messy = { ...tit, safety: 'hit', weight: 'bad', finalVolume: 'bad' };
  assert.deepEqual([run(messy).ok, run(messy).code], [false, 'hit']);
  const bleeding = { ...base, safety: 'bleed', weight: 'bad' };
  assert.equal(run(bleeding).code, 'bleed');
});
