# `@a2m-protocol/core`

Protocol types, Go-compatible canonical serialization, and zero-dependency Web Crypto Ed25519 decision signing & offline verification for **Agent-to-Markets (A2M)**.

- **Target audience**: Independent auditors, regulators, external OMS / venue integrators, and self-hosted A2M services. No FinaiWay account or network access required.
- **Wire scope**: Verified against A2M v2 Go contracts (`schema_version: 2`, hex Ed25519 signatures).

## Install

```bash
npm install @a2m-protocol/core
```

## Offline verification example

```ts
import { verifyDecision, type PublicKey, type SignedDecision } from '@a2m-protocol/core';
import fixture from '@a2m-protocol/core/fixtures/verify.json' with { type: 'json' };

const valid = await verifyDecision(
  fixture.signedDecision as SignedDecision,
  fixture.trustedKeys as PublicKey[]
);
console.log('signature valid:', valid); // true
```

## Exported functions

- `canonicalDecisionBytes(decision): Uint8Array` — byte-for-byte compatible with Go `trust.CanonicalDecisionBytes`.
- `signDecision(decision, privateKey): Promise<SignedDecision>` — signs a complete decision payload via Web Crypto Ed25519.
- `verifyDecision(signedDecision, trustedKeys): Promise<boolean>` — verifies signature offline against caller-trusted `PublicKey[]`.

## Known limits (0.1.0)

- Single-leg order types and `schema_version: 2` payloads.
- Requires Web Crypto Ed25519 support (verified on Node 22.13+; browsers and Cloudflare Workers are compatibility targets).
- `verifyDecision` proves cryptographic authenticity and integrity only—execution liveness (`expires_at`) and settlement state are checked separately.
