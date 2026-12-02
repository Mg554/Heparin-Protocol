import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { PROTOCOL_SET, validateProtocolSet } from '../protocols.mjs';
import { calculate, nomogram } from '../heparin.mjs';

const now = new Date('2026-03-04T12:30:00Z');
const tit = {
  mode: 'titrate', protocol: 'vte', safety: 'clear', confirm: true, basis: 'actual',
  weight: '70', container: 'bag', totalUnits: '25000', finalVolume: '500',
  ceiling: '2000', assay: 'aptt', current: '1000', collected: '2026-03-04T09:00',
};
const clone = () => JSON.parse(JSON.stringify(PROTOCOL_SET));

test('the shipped protocol set validates', () => {
  assert.equal(validateProtocolSet(PROTOCOL_SET), PROTOCOL_SET);
});

test('the protocol set is pure JSON, so it can be exported for sign-off', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(PROTOCOL_SET)), PROTOCOL_SET);
  assert.equal(PROTOCOL_SET.approvedBy, null, 'an unapproved table must not claim an approver');
});

test('malformed tables are rejected at validation, not applied to a dose', () => {
  const broken = [
    ['descending bands', (s) => { s.protocols.vte.zones[2].upper = 35; }, /must increase/],
    ['duplicate band', (s) => { s.protocols.vte.zones[2].upper = 50; }, /must increase/],
    ['two no-change rows', (s) => { s.protocols.vte.zones[4].factor = 0; }, /more than one no-change/],
    ['no no-change row', (s) => { s.protocols.vte.zones[3].factor = 1; }, /no no-change band/],
    ['target drifted from the band', (s) => { s.protocols.acs.targetSeconds = [50, 80]; }, /does not match/],
    ['top band raises the rate', (s) => { s.protocols.vte.zones.at(-1).factor = 1; }, /highest band must reduce/],
    ['bolus on a hold row', (s) => { s.protocols.vte.zones.at(-1).bolusPerKg = 80; }, /non-increasing rate/],
    ['bolus without a cap', (s) => { s.protocols.vte.zones[0].bolusCap = 0; }, /needs a positive cap/],
    ['negative start rate', (s) => { s.protocols.acs.startPerKg = 0; }, /startPerKg must be positive/],
    ['inverted sample window', (s) => { s.sampleWindow.maxAgeMinutes = 60; }, /warnAfterMinutes/],
    ['inclusive band below target', (s) => { s.protocols.vte.zones[2].inclusive = true; }, /must be exclusive/],
  ];
  for (const [name, mutate, expected] of broken) {
    const set = clone();
    mutate(set);
    assert.throws(() => validateProtocolSet(set), expected, name);
  }
});

// Every band edge, from both sides, for every protocol with a table.
test('band boundaries are exact at edge, edge-0.01 and edge+0.01', () => {
  for (const key of Object.keys(PROTOCOL_SET.protocols)) {
    const zones = PROTOCOL_SET.protocols[key].zones;
    if (!zones) continue;
    for (const [i, zone] of zones.entries()) {
      const below = (zone.upper - 0.01).toFixed(2);
      const at = String(zone.upper);
      const above = (zone.upper + 0.01).toFixed(2);
      const next = zones[i + 1] ?? null;

      assert.equal(calculate({ ...tit, protocol: key, lab: below }, now).factor, zone.factor, `${key} ${below}`);

      const atResult = calculate({ ...tit, protocol: key, lab: at }, now);
      const expectedAt = zone.inclusive ? zone.factor : next.factor;
      assert.equal(atResult.factor, expectedAt, `${key} ${at}`);

      const aboveResult = calculate({ ...tit, protocol: key, lab: above }, now);
      if (next === null) {
        assert.equal(aboveResult.ok, false, `${key} ${above} must be refused`);
        assert.equal(aboveResult.code, 'critical');
      } else {
        assert.equal(aboveResult.factor, zone.inclusive ? next.factor : next.factor, `${key} ${above}`);
      }
    }
  }
});

test('nomogram rows mirror the configured bands', () => {
  const rows = nomogram('vte');
  assert.equal(rows.length, PROTOCOL_SET.protocols.vte.zones.length);
  assert.equal(rows[0].band, 'aPTT < 40 s');
  assert.equal(rows[3].band, '60 ≤ aPTT ≤ 100 s');
  assert.equal(rows[3].change, 'No change');
  assert.equal(rows.at(-1).hold, '30 min');
  assert.equal(nomogram('high'), null);
  assert.equal(nomogram('constructor'), null);
});
