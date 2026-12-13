import fs from 'node:fs';
import { canonicalDecisionBytes, verifyDecision } from '@a2m-protocol/core';

const fixture = JSON.parse(
  fs.readFileSync(new URL('../packages/core/fixtures/verify.json', import.meta.url), 'utf8')
);

const canonical = Buffer.from(canonicalDecisionBytes(fixture.signedDecision.decision)).toString('hex');
const valid = await verifyDecision(fixture.signedDecision, fixture.trustedKeys);

console.log('canonical matches Go:', canonical === fixture.canonicalHex);
console.log('offline signature valid:', valid);
