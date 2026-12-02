import {
  calculate, formatNote, preparation, nomogram,
  collectFieldIssues, VERSION, SAMPLE_WINDOW,
} from './heparin.mjs';

const el = (id) => document.getElementById(id);
const form = el('calculator');
const field = (name) => form.elements.namedItem(name);

const messages = {
  hit: 'Suspected heparin-induced thrombocytopenia (HIT). No dose displayed. Follow the local HIT escalation pathway.',
  bleed: 'Active bleeding flagged. No dose displayed. Follow the local urgent escalation pathway.',
  safety: 'Select the scenario\u2019s bleeding or HIT status.',
  platelets: 'Enter both platelet counts in \u00d710\u2079/L, with a positive reference count.',
  plateletFall: 'Platelet fall of at least 50%. No dose displayed. Verify the trend and escalate for assessment; this is not a HIT diagnosis.',
  mode: 'Select initiation or titration.',
  protocol: 'Select a sample protocol supported by this workflow.',
  critical: 'Critical lab flag or aPTT in the highest sample band. No dose or restart displayed. Follow local critical-result procedures.',
  antiXaValue: 'Enter a reportable UFH anti-Xa result in IU/mL (up to three decimal places).',
  antiXaLimit: 'Enter the positive upper anti-Xa limit from the scenario, in IU/mL.',
  antiXaHigh: 'UFH anti-Xa exceeds the entered upper limit. No adjustment displayed. Use the local anti-Xa protocol.',
  antiXaUnsupported: 'No approved anti-Xa dosing rules are configured. No adjustment displayed.',
  assay: 'Select the assay used for the monitoring sample.',
  aptt: 'Enter a numeric aPTT of at least 10 seconds for this simulation.',
  current: 'Enter a positive running rate up to 5,000 units/h. This workflow does not start or restart an infusion.',
  collected: 'Enter a valid sample collection date and time, not in the future.',
  sampleExpired: `This monitoring sample is older than ${SAMPLE_WINDOW.maxAgeMinutes / 60} hours. No adjustment displayed. Recollect before titrating.`,
  confirm: 'Verify the fictional inputs and check the confirmation box.',
  basis: 'Select the dosing-weight basis specified by the scenario.',
  weight: 'Enter a dosing weight from 30 to 200 kg, with up to two decimal places. Outside this sample range, no dose is displayed.',
  container: 'Choose infusion bag or syringe.',
  totalUnits: 'Enter 1 to 1,000,000 total units as a whole number, without commas.',
  finalVolume: 'Enter a final volume from 0.01 to 10,000 mL, with up to two decimal places and no commas.',
  ceiling: 'Enter a positive scenario ceiling up to 5,000 units/h, with up to two decimal places.',
  currentAboveCeiling: 'The current rate already exceeds the entered ceiling. No adjustment displayed.',
  nonpositive: 'The sample adjustment would produce a nonpositive rate. No adjustment or restart displayed.',
  aboveCeiling: 'The calculated or rounded rate exceeds the entered ceiling. No dose displayed.',
  pumpAboveCeiling: 'Pump rounding would exceed the applicable ceiling. No pump setting displayed.',
  pumpZero: 'The calculated flow rounds to zero at the example pump precision. No pump setting displayed.',
  direction: 'Pump rounding does not preserve the intended adjustment. Review manually; no pump setting displayed.',
  doubleCheckMismatch: 'The independent re-entry does not match the original entry. No dose displayed. Both people should re-read the label and the scenario, then start again.',
};

// Stops that are about patient safety, not data entry: shown alone, never in a list.
const SAFETY_STOPS = new Set(['hit', 'bleed', 'plateletFall', 'critical', 'antiXaHigh', 'antiXaUnsupported', 'sampleExpired', 'doubleCheckMismatch']);
const LABELS = {
  weight: 'Dosing weight', totalUnits: 'Total heparin', finalVolume: 'Final prepared volume',
  ceiling: 'Scenario infusion ceiling', current: 'Current running infusion', lab: 'Lab result',
  collected: 'Sample collected', container: 'Container', protocol: 'Sample protocol',
  basis: 'Dosing-weight basis', safety: 'Bleeding or suspected HIT', assay: 'Assay',
  confirm: 'Confirmation', antiXaUpper: 'Anti-Xa upper limit',
  plateletReference: 'Platelet reference count', plateletCurrent: 'Platelet current count',
};

let snapshot = null;

const timezone = (() => {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; }
})();

function clear() {
  snapshot = null;
  el('result').hidden = true;
  el('note').value = '';
  el('breakdown').replaceChildren();
  el('warnings').textContent = '';
  el('warnings').hidden = true;
  el('headline-value').textContent = '—';
  el('headline-secondary').textContent = '';
  el('error').hidden = true;
  el('error').textContent = '';
  el('error-summary').hidden = true;
  el('error-summary-list').replaceChildren();
  el('copy-status').textContent = '';
  for (const input of form.querySelectorAll('[aria-invalid]')) input.removeAttribute('aria-invalid');
  for (const row of el('nomogram-body').querySelectorAll('tr[aria-current]')) row.removeAttribute('aria-current');
}

/* ---------- live previews ---------- */

function showPreparation() {
  const prep = preparation({
    container: field('container').value,
    totalUnits: field('totalUnits').value,
    finalVolume: field('finalVolume').value,
  });
  const text = prep.ok
    ? `${prep.container}: ${prep.totalUnits} units ÷ ${prep.finalVolume} mL = ${prep.concentrationText} units/mL`
    : 'Enter a container, total heparin and final volume to see the concentration.';
  const preview = el('preparation-preview');
  if (preview.textContent !== text) preview.textContent = text;
}

// Local time in, UTC out. The hidden field keeps the exact format the engine expects.
function syncCollected() {
  const local = el('collectedLocal').value;
  const hidden = el('collected');
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local)) {
    hidden.value = '';
    el('collected-utc').textContent = '—';
    return;
  }
  const instant = new Date(local);
  if (!Number.isFinite(+instant)) {
    hidden.value = '';
    el('collected-utc').textContent = 'not a valid local time';
    return;
  }
  const utc = instant.toISOString().slice(0, 16);
  hidden.value = utc;
  el('collected-utc').textContent = `${utc.replace('T', ' ')} UTC`;
}

function showNomogram() {
  const rows = nomogram(field('protocol').value);
  const body = el('nomogram-body');
  if (!rows) {
    const cell = document.createElement('td');
    cell.colSpan = 4;
    cell.textContent = 'No titration table is configured for this scenario.';
    const row = document.createElement('tr');
    row.append(cell);
    body.replaceChildren(row);
    return;
  }
  body.replaceChildren(...rows.map((row) => {
    const tr = document.createElement('tr');
    tr.dataset.upper = String(row.upper);
    for (const text of [row.band, row.change, row.bolus, row.hold]) {
      const td = document.createElement('td');
      td.textContent = text;   // Text only: no dynamic value is ever parsed as HTML.
      tr.append(td);
    }
    return tr;
  }));
}

/* ---------- mode and assay ---------- */

function configureAssay() {
  const assay = field('assay').value;
  const xa = assay === 'antiXa';
  el('lab-label').textContent = xa ? 'UFH anti-Xa (IU/mL)' : assay === 'aptt' ? 'aPTT (seconds)' : 'Lab result';
  el('anti-limit').hidden = !xa;
  field('antiXaUpper').disabled = !xa;
  el('sample-time').hidden = xa;
  field('collected').disabled = xa;
  field('current').disabled = xa;
  for (const node of document.querySelectorAll('.verify-titrate')) node.hidden = xa || !field('doubleCheck').checked;
}

// Switching workflow no longer wipes the form: preparation and weight carry over.
const CARRY_OVER = ['protocol', 'basis', 'weight', 'ceiling', 'safety', 'container', 'totalUnits', 'finalVolume'];

function configureMode() {
  const titrating = location.hash === '#titrate';
  const kept = Object.fromEntries(CARRY_OVER.map((name) => [name, field(name).value]));
  clear();
  field('confirm').checked = false;
  field('doubleCheck').checked = false;
  el('verify-panel').hidden = true;
  field('mode').value = titrating ? 'titrate' : 'start';
  for (const [name, value] of Object.entries(kept)) field(name).value = value;

  el('labs').hidden = !titrating;
  el('labs').disabled = !titrating;
  el('high').hidden = titrating;
  el('high').disabled = titrating;
  if (titrating && field('protocol').value === 'high') field('protocol').value = '';
  el(titrating ? 'init-link' : 'titrate-link').removeAttribute('aria-current');
  el(titrating ? 'titrate-link' : 'init-link').setAttribute('aria-current', 'location');
  el('prep-context').hidden = !titrating;
  el('confirm-context').hidden = !titrating;
  configureAssay();
  showPreparation();
  showNomogram();
}

/* ---------- invalidation ---------- */

function invalidate(event) {
  if (event.target !== field('confirm')) field('confirm').checked = false;
  clear();
  const name = event.target.name || event.target.id;
  if (['container', 'totalUnits', 'finalVolume'].includes(name)) showPreparation();
  if (name === 'collectedLocal') syncCollected();
  if (name === 'protocol') showNomogram();
}

form.addEventListener('input', invalidate);
form.addEventListener('change', (event) => {
  invalidate(event);
  if (event.target === field('assay')) {
    for (const name of ['lab', 'antiXaUpper', 'current', 'verifyLab', 'verifyCurrent']) field(name).value = '';
    el('collectedLocal').value = '';
    syncCollected();
    field('critical').checked = false;
    configureAssay();
  }
  if (event.target === field('doubleCheck')) {
    const on = field('doubleCheck').checked;
    el('verify-panel').hidden = !on;
    for (const name of ['verifyWeight', 'verifyTotalUnits', 'verifyFinalVolume', 'verifyLab', 'verifyCurrent']) field(name).value = '';
    configureAssay();
  }
});

window.addEventListener('hashchange', configureMode);
window.addEventListener('pageshow', (event) => { if (event.persisted) configureMode(); });

/* ---------- errors ---------- */

function showSingleError(result) {
  const error = el('error');
  error.hidden = false;
  error.textContent = messages[result.code] ?? 'Calculation unavailable. Verify the inputs.';
  const fields = result.fields?.length ? result.fields : result.field ? [result.field] : [];
  for (const name of fields) {
    const input = field(name);
    if (input) input.setAttribute('aria-invalid', 'true');
  }
  const first = fields[0] && field(fields[0]);
  if (first) first.focus(); else error.scrollIntoView({ block: 'nearest' });
}

// Every malformed field at once, each one a link straight to the input.
function showErrorSummary(issues) {
  const list = el('error-summary-list');
  list.replaceChildren(...issues.map(({ field: name, code }) => {
    const input = field(name);
    if (input) input.setAttribute('aria-invalid', 'true');
    const link = document.createElement('a');
    link.href = `#${input?.id ?? name}`;
    link.textContent = `${LABELS[name] ?? name}: ${messages[code]}`;
    link.addEventListener('click', (event) => { event.preventDefault(); input?.focus(); });
    const li = document.createElement('li');
    li.append(link);
    return li;
  }));
  const summary = el('error-summary');
  summary.hidden = false;
  summary.focus();
}

/* ---------- submit ---------- */

form.addEventListener('submit', (event) => {
  event.preventDefault();
  clear();
  const data = Object.fromEntries(new FormData(form));
  const input = {
    ...data,
    timezone,
    confirm: data.confirm === 'on',
    critical: data.critical === 'on',
    doubleCheck: data.doubleCheck === 'on',
  };
  const result = calculate(input);

  if (!result.ok) {
    if (SAFETY_STOPS.has(result.code)) { showSingleError(result); return; }
    const issues = collectFieldIssues(input);
    if (issues.length > 1) { showErrorSummary(issues); return; }
    showSingleError(result);
    return;
  }

  const r = snapshot = result;

  const warnings = [
    r.high ? 'aPTT is above the sample target.' : '',
    r.staleSample ? `Monitoring sample is ${r.sampleAgeMinutes} minutes old, beyond the ${SAMPLE_WINDOW.warnAfterMinutes}-minute freshness window.` : '',
    r.holdMinutes ? `Sample nomogram hold: ${r.holdMinutes} minutes. No restart is authorized.` : '',
    r.rawBolus > r.bolus ? `Sample bolus cap applied (${r.bolusCap} units).` : '',
    r.capped ? `Sample ACS starting-rate cap applied (${r.doseRate} units/h).` : '',
    r.roundingDifference ? `Pump rounding delivers ${r.roundingDifference.unitsText} units/h ${r.roundingDifference.direction} the intended example rate.` : '',
  ].filter(Boolean);
  el('warnings').textContent = warnings.join(' ');
  el('warnings').hidden = warnings.length === 0;

  // The pump setting is the number acted on, so it leads.
  if (r.noChange) {
    el('headline-value').textContent = String(r.current);
    el('headline-unit').textContent = 'units/h — no change';
    el('headline-secondary').textContent = 'Keep the running infusion. No new pump setting.';
  } else {
    el('headline-value').textContent = r.pumpRate.toFixed(1);
    el('headline-unit').textContent = 'mL/h';
    el('headline-secondary').textContent = `${r.doseRate} units/h${r.bolus > 0 ? ` · bolus ${r.bolus} units` : ''} · ${r.prep.concentrationText} units/mL`;
  }

  const lines = [
    `${r.protocol} · ${r.weight} kg (${r.basis})${r.band ? ` · ${r.lab} s matched ${r.band}` : ''}.`,
    `${r.prep.container}: ${r.prep.totalUnits} units ÷ ${r.prep.finalVolume} mL = ${r.prep.concentrationText} units/mL.`,
    r.bolusFactor === 0
      ? 'Sample bolus: none.'
      : `Bolus: ${r.bolusFactor} units/kg × ${r.weight} kg = ${r.rawBolus} units; sample cap ${r.bolusCap} units → ${r.bolus} units. The preparation concentration is not used for bolus volume.`,
    r.noChange
      ? `No change: keep the current ${r.current} units/h without rounding. No new pump setting.`
      : `${r.current === null ? '' : `${r.current} units/h + `}(${r.factor} units/kg/h × ${r.weight} kg) = ${r.rawRate} units/h. Round to nearest 10 → ${r.roundedRate} units/h${r.capped ? `; apply starting cap → ${r.doseRate} units/h` : ''}.`,
    r.noChange
      ? ''
      : `${r.doseRate} units/h ÷ the exact preparation concentration, rounded to 0.1 mL/h → ${r.pumpRate.toFixed(1)} mL/h (${r.deliveredText} units/h at pump precision).`,
    r.doubleChecked ? 'Independent re-entry check: all compared values matched.' : '',
  ].filter(Boolean);

  el('breakdown').replaceChildren(...lines.map((text) => {
    const li = document.createElement('li');
    li.textContent = text;
    return li;
  }));

  // Highlight the matched row so the user can check the table, not trust the output.
  if (r.band) {
    const row = [...el('nomogram-body').querySelectorAll('tr')].find((tr) => tr.children[0]?.textContent === r.band);
    if (row) row.setAttribute('aria-current', 'true');
  }

  el('note').value = formatNote(r);
  el('result').hidden = false;
  el('result-title').focus();
});

/* ---------- copy ---------- */

el('copy').addEventListener('click', async () => {
  const captured = snapshot;
  if (!captured) return;
  try {
    await navigator.clipboard.writeText(formatNote(captured));
    if (snapshot === captured) el('copy-status').textContent = 'Simulation note copied. Not an order.';
  } catch {
    if (snapshot !== captured) return;
    const note = el('note');
    note.closest('details').open = true;
    note.focus();
    note.select();
    el('copy-status').textContent = 'Clipboard unavailable. The note is selected for manual copying.';
  }
});

/* ---------- init ---------- */

el('timezone').value = timezone;
el('tz-name').textContent = timezone;
el('version').textContent = `Sample rules ${VERSION}, not approved for use.`;
el('collectedLocal').addEventListener('change', syncCollected);
configureMode();
el('controls').disabled = false;
