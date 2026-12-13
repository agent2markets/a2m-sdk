import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  canonicalDecisionBytes,
  signDecision,
  verifyDecision,
} from '../packages/core/dist/index.js';

const fixture = JSON.parse(
  fs.readFileSync(new URL('../packages/core/fixtures/verify.json', import.meta.url), 'utf8')
);

function bytesToHex(bytes) {
  return Buffer.from(bytes).toString('hex');
}

test('canonicalDecisionBytes matches Go byte-for-byte and verifies Go-signed ACCEPT decision', async () => {
  const actualHex = bytesToHex(canonicalDecisionBytes(fixture.signedDecision.decision));
  assert.equal(actualHex, fixture.canonicalHex);

  const ok = await verifyDecision(fixture.signedDecision, fixture.trustedKeys);
  assert.equal(ok, true);

  // Tampering qty must fail verification
  const tampered = structuredClone(fixture.signedDecision);
  tampered.decision.qty = '999';
  assert.equal(await verifyDecision(tampered, fixture.trustedKeys), false);

  // Unknown key_id must fail verification
  assert.equal(await verifyDecision(fixture.signedDecision, []), false);
});

test('handles Unicode Chinese text, nested account_key, venue_extensions, and decimal strings identically to Go', async () => {
  for (const vec of fixture.edgeCases) {
    const actualHex = bytesToHex(canonicalDecisionBytes(vec.signedDecision.decision));
    assert.equal(actualHex, vec.canonicalHex, `canonical mismatch for ${vec.name}`);

    // Ensure Chinese characters are NOT \uXXXX escaped (ensure_ascii=False) and decimal strings remain strings
    const canonicalStr = new TextDecoder().decode(canonicalDecisionBytes(vec.signedDecision.decision));
    assert.ok(canonicalStr.includes('风控拦截测试'));
    assert.ok(canonicalStr.includes('"99500.25"'));
    assert.ok(canonicalStr.includes('"0.05"'));

    assert.equal(await verifyDecision(vec.signedDecision, vec.trustedKeys), true);
  }

  // Ensure TS never normalizes/strips decimal strings such as "1.00"
  const trailingZero = structuredClone(fixture.signedDecision.decision);
  trailingZero.qty = '1.00';
  const encoded = new TextDecoder().decode(canonicalDecisionBytes(trailingZero));
  assert.ok(encoded.includes('"qty":"1.00"'));
});

test('canonicalDecisionBytes rejects bare non-integer floats and undefined fields', () => {
  const withFloat = structuredClone(fixture.signedDecision.decision);
  withFloat.bad_float = 1.5;
  assert.throws(() => canonicalDecisionBytes(withFloat), TypeError);

  const withUndefined = structuredClone(fixture.signedDecision.decision);
  withUndefined.code = undefined;
  assert.throws(() => canonicalDecisionBytes(withUndefined), TypeError);
});

test('signDecision with ephemeral Web Crypto Ed25519 key self-verifies cleanly', async () => {
  const keyPair = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
  const rawPub = new Uint8Array(await crypto.subtle.exportKey('raw', keyPair.publicKey));
  const pubHex = bytesToHex(rawPub);
  const keyId = pubHex.slice(0, 16);

  const decision = structuredClone(fixture.signedDecision.decision);
  decision.key_id = keyId;
  decision.decision_id = 'dec_ephemeral_test';

  const signed = await signDecision(decision, keyPair.privateKey);
  assert.equal(signed.signature.length, 128);

  const trustedKeys = [{ key_id: keyId, algorithm: 'Ed25519', public_key: pubHex }];
  assert.equal(await verifyDecision(signed, trustedKeys), true);

  signed.decision.price_collar_bps = 999;
  assert.equal(await verifyDecision(signed, trustedKeys), false);
});
