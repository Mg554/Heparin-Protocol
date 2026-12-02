// Repository-derived sample rules only. This is not an approved clinical protocol.
// Shape is pure JSON so tools/export-protocols.mjs can emit it verbatim for review.
// `null` means "no documented cap" (treated as unbounded) or "not recorded".

export const PROTOCOL_SET = {
  version: 'audit-demo-3',
  source: 'Reconstructed from the retired UI at 1dcae4bd. Not a publication or site policy.',
  approvedBy: null,      // Must be a named committee before any non-simulation use.
  effectiveDate: null,
  reviewedOn: null,
  sampleWindow: { warnAfterMinutes: 240, maxAgeMinutes: 360 },
  limits: {
    weightKg:        { min: 30,   max: 200,     places: 2 },
    ceiling:         { min: 0.01, max: 5000,    places: 2 },
    current:         { min: 0.01, max: 5000,    places: 2 },
    // Parsed with two places, then rejected below minReportable so that a
    // mistyped "9.99" is a format error rather than a silently tiny aPTT.
    apttSeconds:     { min: 0.01, max: null,    places: 2, minReportable: 10 },
    antiXa:          { min: 0,    max: 1000,    places: 3 },
    antiXaUpper:     { min: 0.001, max: 1000,   places: 3 },
    plateletRef:     { min: 0.01, max: 10000,   places: 2 },
    plateletCurrent: { min: 0,    max: 10000,   places: 2 },
    // One decimal place is allowed so "25000.5" parses and is then rejected as
    // a non-integer, instead of failing as an unreadable string.
    totalUnits:      { min: 1,    max: 1000000, places: 1 },
    finalVolumeMl:   { min: 0.01, max: 10000,   places: 2 },
  },
  protocols: {
    vte: {
      label: 'DVT/PE',
      bolusPerKg: 80, bolusCap: 5000,
      startPerKg: 18, startCap: null,
      targetSeconds: [60, 100],
      zones: [
        { upper: 40,  inclusive: false, factor: 3,  bolusPerKg: 80, bolusCap: 5000, holdMinutes: 0 },
        { upper: 50,  inclusive: false, factor: 2,  bolusPerKg: 40, bolusCap: 3000, holdMinutes: 0 },
        { upper: 60,  inclusive: false, factor: 1,  bolusPerKg: 0,  bolusCap: 0,    holdMinutes: 0 },
        { upper: 100, inclusive: true,  factor: 0,  bolusPerKg: 0,  bolusCap: 0,    holdMinutes: 0 },
        { upper: 120, inclusive: true,  factor: -1, bolusPerKg: 0,  bolusCap: 0,    holdMinutes: 0 },
        { upper: 150, inclusive: true,  factor: -2, bolusPerKg: 0,  bolusCap: 0,    holdMinutes: 30 },
      ],
    },
    acs: {
      label: 'ACS/NSTEMI',
      bolusPerKg: 60, bolusCap: 4000,
      startPerKg: 12, startCap: 1000,
      targetSeconds: [50, 70],
      zones: [
        { upper: 40,  inclusive: false, factor: 2,  bolusPerKg: 60, bolusCap: 4000, holdMinutes: 0 },
        { upper: 50,  inclusive: false, factor: 1,  bolusPerKg: 0,  bolusCap: 0,    holdMinutes: 0 },
        { upper: 70,  inclusive: true,  factor: 0,  bolusPerKg: 0,  bolusCap: 0,    holdMinutes: 0 },
        { upper: 90,  inclusive: true,  factor: -1, bolusPerKg: 0,  bolusCap: 0,    holdMinutes: 0 },
        { upper: 120, inclusive: true,  factor: -2, bolusPerKg: 0,  bolusCap: 0,    holdMinutes: 30 },
      ],
    },
    high: {
      label: 'High bleeding risk (sample)',
      bolusPerKg: 0, bolusCap: 0,
      startPerKg: 18, startCap: null,
      targetSeconds: null,
      zones: null,              // Initiation only. Titration is refused.
    },
  },
};

// Thrown at import time: a malformed table must stop the app, not dose from it.
export function validateProtocolSet(set) {
  const fail = (message) => { throw new Error(`protocols.mjs: ${message}`); };
  if (!set || typeof set !== 'object') fail('missing protocol set');
  if (typeof set.version !== 'string' || set.version.trim() === '') fail('version must be a non-empty string');

  const window = set.sampleWindow;
  if (!window || !(window.warnAfterMinutes > 0) || !(window.maxAgeMinutes >= window.warnAfterMinutes)) {
    fail('sampleWindow needs 0 < warnAfterMinutes <= maxAgeMinutes');
  }

  for (const [name, limit] of Object.entries(set.limits)) {
    if (!(limit.min >= 0)) fail(`limit ${name}: min must be >= 0`);
    if (limit.max !== null && !(limit.max > limit.min)) fail(`limit ${name}: max must exceed min`);
    if (!Number.isInteger(limit.places) || limit.places < 0 || limit.places > 6) fail(`limit ${name}: places must be 0-6`);
  }

  const keys = Object.keys(set.protocols ?? {});
  if (keys.length === 0) fail('no protocols defined');

  for (const key of keys) {
    const p = set.protocols[key];
    const where = `protocol ${key}`;
    if (typeof p.label !== 'string' || p.label === '') fail(`${where}: label required`);
    if (!(p.startPerKg > 0)) fail(`${where}: startPerKg must be positive`);
    if (p.startCap !== null && !(p.startCap > 0)) fail(`${where}: startCap must be null or positive`);
    if (!(p.bolusPerKg >= 0) || !(p.bolusCap >= 0)) fail(`${where}: bolus values must be >= 0`);
    if (p.bolusPerKg > 0 && !(p.bolusCap > 0)) fail(`${where}: a bolus per kg needs a positive cap`);

    if (p.zones === null) {
      if (p.targetSeconds !== null) fail(`${where}: a target without zones cannot be applied`);
      continue;
    }
    if (!Array.isArray(p.zones) || p.zones.length < 2) fail(`${where}: at least two zones required`);

    let previous = null;
    let zero = null;
    p.zones.forEach((z, i) => {
      const at = `${where} zone ${i}`;
      if (!(z.upper > 0)) fail(`${at}: upper must be positive`);
      if (previous && !(z.upper > previous.upper)) fail(`${at}: upper must increase (gap or duplicate band)`);
      if (typeof z.inclusive !== 'boolean') fail(`${at}: inclusive must be true or false`);
      if (!Number.isFinite(z.factor)) fail(`${at}: factor must be a finite number`);
      if (!(z.bolusPerKg >= 0) || !(z.bolusCap >= 0)) fail(`${at}: bolus values must be >= 0`);
      // Direction before cap: a bolus on a hold row is the more specific fault.
      if (z.bolusPerKg > 0 && z.factor <= 0) fail(`${at}: a bolus with a non-increasing rate is not supported`);
      if (z.bolusPerKg > 0 && !(z.bolusCap > 0)) fail(`${at}: a bolus per kg needs a positive cap`);
      if (!Number.isInteger(z.holdMinutes) || z.holdMinutes < 0) fail(`${at}: holdMinutes must be a whole number >= 0`);
      if (z.factor === 0) {
        if (zero !== null) fail(`${where}: more than one no-change band`);
        zero = i;
      }
      previous = z;
    });

    if (zero === null) fail(`${where}: no no-change band`);
    if (zero === 0) fail(`${where}: the no-change band cannot be the lowest band`);
    const target = p.targetSeconds;
    if (!Array.isArray(target) || target.length !== 2) fail(`${where}: targetSeconds must be [low, high]`);
    if (p.zones[zero - 1].upper !== target[0] || p.zones[zero].upper !== target[1]) {
      fail(`${where}: targetSeconds ${target.join('-')} does not match the no-change band`);
    }
    if (p.zones[zero - 1].inclusive) fail(`${where}: the band below target must be exclusive so the target lower bound is included`);
    if (!p.zones[zero].inclusive) fail(`${where}: the no-change band must include its upper bound`);
    if (!(p.zones.at(-1).factor < 0)) fail(`${where}: the highest band must reduce the rate`);
  }
  return set;
}
