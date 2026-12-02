// Writes protocols.json for committee review. Run: node tools/export-protocols.mjs
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { PROTOCOL_SET, validateProtocolSet } from '../protocols.mjs';

validateProtocolSet(PROTOCOL_SET);

const target = new URL('../protocols.json', import.meta.url);
const serialized = `${JSON.stringify(PROTOCOL_SET, null, 2)}\n`;

if (process.argv.includes('--check')) {
  const current = existsSync(target) ? readFileSync(target, 'utf8') : '';
  if (current !== serialized) {
    console.error('protocols.json is out of date. Run: node tools/export-protocols.mjs');
    process.exit(1);
  }
  console.log('protocols.json matches protocols.mjs');
} else {
  writeFileSync(target, serialized);
  console.log(`Wrote protocols.json (version ${PROTOCOL_SET.version}).`);
}
