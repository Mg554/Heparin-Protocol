// Repository-derived sample rules only. This is not an approved clinical protocol.
// Values rounded for display never feed back into a calculation, a ceiling test,
// or a titration-direction test.

import { PROTOCOL_SET, validateProtocolSet } from './protocols.mjs';

validateProtocolSet(PROTOCOL_SET);

export const VERSION = PROTOCOL_SET.version;
export const SAMPLE_WINDOW = PROTOCOL_SET.sampleWindow;
export const SIGN_OFF = { approvedBy: PROTOCOL_SET.approvedBy, effectiveDate: PROTOCOL_SET.effectiveDate };

const protocols = PROTOCOL_SET.protocols;
const L = PROTOCOL_SET.limits;
const CHECKED_FIELDS = ['weight', 'totalUnits', 'finalVolume', 'ceiling', 'current', 'lab'];

const stop = (code, field = null) => ({ ok: false, code, field });
const q2 = (n) => Math.round(n * 100) / 100;
const unbounded = (value) => (value === null ? Infinity : value);

/* ---------------- decimal parsing ---------------- */

const patterns = new Map();
function pattern(places) {
  let re = patterns.get(places);
  if (!re) {
    re = new RegExp(`^(?:[0-9]+(?:\\.[0-9]{1,${places}})?|\\.[0-9]{1,${places}})$`);
    patterns.set(places, re);
  }
  return re;
}

// Plain decimals only: no JS coercion, exponent notation, separators, or silent rounding.
export function parseDecimal(raw, limit) {
  if (typeof raw !== 'string' || raw.length > 32) return null;
  const value = raw.trim();
  if (!pattern(limit.places).test(value)) return null;
  const n = Number(value);
  return n >= limit.min && n <= unbounded(limit.max) ? n : null;
}

/* ---------------- exact ratio arithmetic ---------------- */

const roundRatio = (n, d) => (2n * n + d) / (2n * d);

function ratioText(n, d) {
  const scale = 1000000n;
  const scaled = roundRatio(n * scale, d);
  const fraction = String(scaled % scale).padStart(6, '0').replace(/0+$/, '');
  return `${scaled * d === n * scale ? '' : '≈ '}${scaled / scale}${fraction ? `.${fraction}` : ''}`;
}

/* ---------------- preparation ---------------- */

export function preparation(input) {
  const container = input.container === 'bag' ? 'Infusion bag' : input.container === 'syringe' ? 'Syringe' : null;
  if (!container) return stop('container', 'container');
  // Data-entry bounds for the simulation, not approved concentration limits.
  const totalUnits = parseDecimal(input.totalUnits, L.totalUnits);
  if (totalUnits === null || !Number.isInteger(totalUnits)) return stop('totalUnits', 'totalUnits');
  const finalVolume = parseDecimal(input.finalVolume, L.finalVolumeMl);
  if (finalVolume === null) return stop('finalVolume', 'finalVolume');
  const volumeHundredths = BigInt(Math.round(finalVolume * 100));
  const concentrationText = ratioText(BigInt(totalUnits) * 100n, volumeHundredths);
  return { ok: true, container, totalUnits, finalVolume, concentrationText };
}

/* ---------------- stage 1: safety gate ---------------- */

const present = (value) => value != null && (typeof value !== 'string' || value.trim() !== '');

export function checkSafety(input) {
  if (input.safety !== 'clear') {
    return stop(input.safety === 'hit' ? 'hit' : input.safety === 'bleed' ? 'bleed' : 'safety', 'safety');
  }
  const pairEntered = present(input.plateletReference) || present(input.plateletCurrent);
  const plateletReference = pairEntered ? parseDecimal(input.plateletReference, L.plateletRef) : null;
  const plateletCurrent = pairEntered ? parseDecimal(input.plateletCurrent, L.plateletCurrent) : null;
  if (pairEntered && plateletReference === null) return stop('platelets', 'plateletReference');
  if (pairEntered && plateletCurrent === null) return stop('platelets', 'plateletCurrent');
  // A fall of 50% or more. Integer comparison; no float equality at the boundary.
  if (pairEntered && Math.round(plateletCurrent * 200) <= Math.round(plateletReference * 100)) return stop('plateletFall');
  return { ok: true, plateletReference, plateletCurrent };
}

/* ---------------- stage 2: protocol ---------------- */

export function resolveProtocol(input) {
  const titrating = input.mode === 'titrate';
  if (!titrating && input.mode !== 'start') return stop('mode', 'mode');
  const protocol = Object.hasOwn(protocols, input.protocol) ? protocols[input.protocol] : null;
  if (!protocol || (titrating && !protocol.zones)) return stop('protocol', 'protocol');
  return { ok: true, protocol, titrating };
}

/* ---------------- stage 3: monitoring sample ---------------- */

function parseCollected(raw, now) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(raw || '')) return null;
  const sampleTime = new Date(`${raw}:00Z`);
  if (!Number.isFinite(+sampleTime)) return null;
  // Round-trip rejects impossible civil times such as 2026-02-29T10:00 or 24:00.
  if (sampleTime.toISOString().slice(0, 16) !== raw) return null;
  if (+sampleTime > +now) return null;
  return sampleTime;
}

export function readMonitoringSample(input, protocol, now) {
  if (input.critical === true) return stop('critical');
  if (input.assay === 'antiXa') {
    const lab = parseDecimal(input.lab, L.antiXa);
    if (lab === null) return stop('antiXaValue', 'lab');
    const upper = parseDecimal(input.antiXaUpper, L.antiXaUpper);
    if (upper === null) return stop('antiXaLimit', 'antiXaUpper');
    // Alert only: no anti-Xa nomogram is configured, so no dose is ever returned.
    return stop(lab > upper ? 'antiXaHigh' : 'antiXaUnsupported');
  }
  if (input.assay !== 'aptt') return stop('assay', 'assay');

  const lab = parseDecimal(input.lab, L.apttSeconds);
  if (lab === null) return stop('aptt', 'lab');
  if (lab > protocol.zones.at(-1).upper) return stop('critical');
  if (lab < L.apttSeconds.minReportable) return stop('aptt', 'lab');

  const index = protocol.zones.findIndex((z) => (z.inclusive ? lab <= z.upper : lab < z.upper));
  const zone = protocol.zones[index];
  const previous = protocol.zones[index - 1];
  const band = `${previous ? `${previous.upper} ${previous.inclusive ? '<' : '≤'} ` : ''}aPTT ${zone.inclusive ? '≤' : '<'} ${zone.upper} s`;

  const current = parseDecimal(input.current, L.current);
  if (current === null) return stop('current', 'current');

  const sampleTime = parseCollected(input.collected, now);
  if (sampleTime === null) return stop('collected', 'collected');
  const ageMinutes = Math.floor((+now - +sampleTime) / 60000);
  if (ageMinutes > SAMPLE_WINDOW.maxAgeMinutes) return stop('sampleExpired', 'collected');

  return {
    ok: true,
    lab,
    zone,
    band,
    current,
    collected: sampleTime.toISOString(),
    ageMinutes,
    stale: ageMinutes > SAMPLE_WINDOW.warnAfterMinutes,
    high: protocol.targetSeconds !== null && lab > protocol.targetSeconds[1],
  };
}

/* ---------------- stage 4: ordered rate in units/h ---------------- */

export function computeRate({ titrating, protocol, zone, weight, current, ceiling }) {
  const factor = titrating ? zone.factor : protocol.startPerKg;
  const noChange = titrating && factor === 0;
  const rawRate = q2((current ?? 0) + factor * weight);
  const bolusPerKg = titrating ? zone.bolusPerKg : protocol.bolusPerKg;
  const bolusCap = titrating ? zone.bolusCap : protocol.bolusCap;
  const rawBolus = q2(bolusPerKg * weight);
  const bolus = Math.min(rawBolus, bolusCap);
  // A no-change row keeps the running rate exactly; rounding it would move the dose.
  const roundedRate = noChange ? rawRate : Math.round(rawRate / 10) * 10;
  const tableCap = titrating ? Infinity : unbounded(protocol.startCap);
  const doseRate = Math.min(roundedRate, tableCap);

  if (rawRate <= 0 || doseRate <= 0) return stop('nonpositive');
  if (Math.min(rawRate, tableCap) > ceiling || doseRate > ceiling) return stop('aboveCeiling');

  return {
    ok: true, factor, noChange, rawRate, roundedRate, doseRate, tableCap,
    bolusFactor: bolusPerKg, bolusCap, rawBolus, bolus,
    capped: !titrating && rawRate > tableCap,
    holdMinutes: titrating ? zone.holdMinutes : 0,
  };
}

/* ---------------- stage 5: pump conversion in mL/h ---------------- */

export function computePump({ prep, doseRate, ceiling, tableCap, titrating, current, factor, noChange }) {
  if (noChange) return { ok: true, pumpRate: null, deliveredText: String(current), roundingDifference: null };

  const volume = BigInt(Math.round(prep.finalVolume * 100));
  const units = BigInt(prep.totalUnits);
  const pumpTenths = roundRatio(BigInt(doseRate) * volume, units * 10n);
  if (pumpTenths === 0n) return stop('pumpZero');

  const deliveredNumerator = pumpTenths * units * 10n;
  const deliveredHundredths = deliveredNumerator * 100n;
  const maximumHundredths = BigInt(Math.round(Math.min(ceiling, tableCap) * 100));
  // The rate the pump actually delivers, not the rounded display value, is capped.
  if (deliveredHundredths > maximumHundredths * volume) return stop('pumpAboveCeiling');

  if (titrating) {
    const currentHundredths = BigInt(Math.round(current * 100));
    const difference = deliveredHundredths - currentHundredths * volume;
    // Pump precision must not cancel or invert the intended adjustment.
    if (factor > 0 ? difference <= 0n : difference >= 0n) return stop('direction');
  }

  const difference = deliveredNumerator - BigInt(doseRate) * volume;
  return {
    ok: true,
    pumpRate: Number(pumpTenths) / 10,
    deliveredText: ratioText(deliveredNumerator, volume),
    roundingDifference: difference === 0n ? null : {
      direction: difference > 0n ? 'above' : 'below',
      unitsText: ratioText(difference > 0n ? difference : -difference, volume),
    },
  };
}

/* ---------------- independent double-check ---------------- */

// Blind re-entry by a second person. Strings are compared as parsed numbers so
// "70.0" and "70" agree, but a transposed digit does not.
export function compareDoubleCheck(input) {
  if (input.doubleCheck !== true) return { ok: true, used: false, fields: [] };
  const titrating = input.mode === 'titrate';
  const pairs = [
    ['weight', L.weightKg, input.weight, input.verifyWeight],
    ['totalUnits', L.totalUnits, input.totalUnits, input.verifyTotalUnits],
    ['finalVolume', L.finalVolumeMl, input.finalVolume, input.verifyFinalVolume],
    ...(titrating && input.assay === 'aptt'
      ? [['lab', L.apttSeconds, input.lab, input.verifyLab],
         ['current', L.current, input.current, input.verifyCurrent]]
      : []),
  ];
  const mismatched = [];
  for (const [name, limit, first, second] of pairs) {
    const a = parseDecimal(first, limit);
    const b = parseDecimal(second, limit);
    if (a === null || b === null || a !== b) mismatched.push(name);
  }
  return mismatched.length === 0
    ? { ok: true, used: true, fields: [] }
    : { ...stop('doubleCheckMismatch', mismatched[0]), fields: mismatched };
}

/* ---------------- field issues for the error summary ---------------- */

// Every malformed numeric field at once, so the UI stops revealing them one at a time.
// Safety stops are never listed here; they are shown alone.
export function collectFieldIssues(input) {
  const titrating = input.mode === 'titrate';
  const checks = [
    ['weight', L.weightKg, input.weight, true],
    ['totalUnits', L.totalUnits, input.totalUnits, true],
    ['finalVolume', L.finalVolumeMl, input.finalVolume, true],
    ['ceiling', L.ceiling, input.ceiling, true],
    ['current', L.current, input.current, titrating && input.assay === 'aptt'],
    ['lab', L.apttSeconds, input.lab, titrating && input.assay === 'aptt'],
  ];
  const issues = [];
  for (const [field, limit, raw, required] of checks) {
    if (!required) continue;
    const value = parseDecimal(raw, limit);
    const bad = value === null
      || (field === 'totalUnits' && !Number.isInteger(value))
      || (field === 'lab' && value < limit.minReportable);
    if (bad) issues.push({ field, code: field === 'lab' ? 'aptt' : field });
  }
  return issues;
}

/* ---------------- nomogram for display ---------------- */

export function nomogram(key) {
  const protocol = Object.hasOwn(protocols, key) ? protocols[key] : null;
  if (!protocol?.zones) return null;
  return protocol.zones.map((zone, i) => {
    const previous = protocol.zones[i - 1];
    return {
      band: `${previous ? `${previous.upper} ${previous.inclusive ? '<' : '≤'} ` : ''}aPTT ${zone.inclusive ? '≤' : '<'} ${zone.upper} s`,
      change: zone.factor === 0 ? 'No change' : `${zone.factor > 0 ? '+' : '−'}${Math.abs(zone.factor)} units/kg/h`,
      bolus: zone.bolusPerKg === 0 ? 'None' : `${zone.bolusPerKg} units/kg (cap ${zone.bolusCap})`,
      hold: zone.holdMinutes === 0 ? '—' : `${zone.holdMinutes} min`,
      upper: zone.upper,
      inclusive: zone.inclusive,
    };
  });
}

/* ---------------- orchestration ---------------- */

export function calculate(input, now = new Date()) {
  const safety = checkSafety(input);
  if (!safety.ok) return safety;

  const chosen = resolveProtocol(input);
  if (!chosen.ok) return chosen;
  const { protocol, titrating } = chosen;

  let sample = null;
  if (titrating) {
    sample = readMonitoringSample(input, protocol, now);
    if (!sample.ok) return sample;
  }

  if (input.confirm !== true) return stop('confirm', 'confirm');
  if (!['actual', 'ideal', 'adjusted'].includes(input.basis)) return stop('basis', 'basis');

  const weight = parseDecimal(input.weight, L.weightKg);
  if (weight === null) return stop('weight', 'weight');

  const prep = preparation(input);
  if (!prep.ok) return prep;

  const ceiling = parseDecimal(input.ceiling, L.ceiling);
  if (ceiling === null) return stop('ceiling', 'ceiling');
  if (sample && sample.current > ceiling) return stop('currentAboveCeiling');

  const verified = compareDoubleCheck(input);
  if (!verified.ok) return verified;

  const rate = computeRate({
    titrating, protocol, zone: sample?.zone, weight,
    current: sample?.current ?? null, ceiling,
  });
  if (!rate.ok) return rate;

  const pump = computePump({
    prep, doseRate: rate.doseRate, ceiling, tableCap: rate.tableCap, titrating,
    current: sample?.current ?? null, factor: rate.factor, noChange: rate.noChange,
  });
  if (!pump.ok) return pump;

  return {
    ok: true,
    mode: input.mode,
    protocol: protocol.label,
    protocolKey: input.protocol,
    basis: input.basis,
    weight,
    current: sample?.current ?? null,
    lab: sample?.lab ?? null,
    collected: sample?.collected ?? null,
    band: sample?.band ?? null,
    sampleAgeMinutes: sample?.ageMinutes ?? null,
    staleSample: sample?.stale ?? false,
    high: sample?.high ?? false,
    timezone: typeof input.timezone === 'string' && input.timezone ? input.timezone : null,
    doubleChecked: verified.used,
    plateletReference: safety.plateletReference,
    plateletCurrent: safety.plateletCurrent,
    prep,
    ceiling,
    factor: rate.factor,
    rawRate: rate.rawRate,
    roundedRate: rate.roundedRate,
    doseRate: rate.doseRate,
    noChange: rate.noChange,
    capped: rate.capped,
    holdMinutes: rate.holdMinutes,
    bolusFactor: rate.bolusFactor,
    bolusCap: rate.bolusCap,
    rawBolus: rate.rawBolus,
    bolus: rate.bolus,
    pumpRate: pump.pumpRate,
    deliveredText: pump.deliveredText,
    roundingDifference: pump.roundingDifference,
    calculatedAt: now.toISOString(),
  };
}

/* ---------------- note ---------------- */

export function formatNote(r) {
  if (!r.ok) return null;
  const localTime = r.collected && r.timezone
    ? ` (${new Date(r.collected).toLocaleString('sv-SE', { timeZone: r.timezone })} ${r.timezone})`
    : '';
  return [
    'SIMULATION DRAFT — NOT AN ORDER — DO NOT PLACE IN A PATIENT CHART',
    `Calculation time (UTC): ${r.calculatedAt} | ${VERSION}`,
    `Workflow: ${r.mode} | Scenario: ${r.protocol} | Dosing weight: ${r.weight} kg (${r.basis})`,
    r.lab === null
      ? 'Monitoring lab: not used for this initiation sample.'
      : `aPTT: ${r.lab} s | Sample time (UTC): ${r.collected}${localTime} | Age: ${r.sampleAgeMinutes} min${r.staleSample ? ' (outside the sample freshness window)' : ''}${r.high ? ' | Above sample target' : ''}`,
    r.band ? `Matched sample band: ${r.band}` : '',
    r.plateletReference === null
      ? 'Platelet trend: not entered.'
      : `Platelets (×10^9/L), reference → current: ${r.plateletReference} → ${r.plateletCurrent}`,
    `${r.prep.container}: ${r.prep.totalUnits} units in ${r.prep.finalVolume} mL final volume (${r.prep.concentrationText} units/mL) | Entered ceiling: ${r.ceiling} units/h`,
    `Bolus example: ${r.bolus} units${r.rawBolus > r.bolus ? ' (sample cap applied)' : ''}`,
    `Current → example dose rate: ${r.current ?? 'not applicable'} → ${r.doseRate} units/h${r.capped ? ' (sample starting cap applied)' : ''}`,
    r.noChange
      ? 'No rate change; no new pump setting.'
      : `Illustrative pump rate: ${r.pumpRate.toFixed(1)} mL/h (${r.deliveredText} units/h at pump precision)`,
    r.roundingDifference
      ? `Pump rounding: ${r.roundingDifference.unitsText} units/h ${r.roundingDifference.direction} the intended example rate.`
      : '',
    r.holdMinutes ? `Sample nomogram hold: ${r.holdMinutes} minutes; no restart authorized.` : '',
    r.doubleChecked ? 'Independent re-entry check: values matched (simulation record only).' : '',
  ].filter(Boolean).join('\n');
}

export { CHECKED_FIELDS };
