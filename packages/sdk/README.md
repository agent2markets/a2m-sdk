# `@a2m-protocol/sdk`

Vendor-neutral TypeScript HTTP v2 client for any **Agent-to-Markets (A2M)** compatible service.

- **Target audience**: Developers connecting to a self-hosted A2M engine or any A2M-compatible control plane. Requires an explicit `baseUrl` and carries zero FinaiWay dependency.

## Install

```bash
npm install @a2m-protocol/sdk
```

## Example (Keyless External Authorization)

```ts
import { createClient, verifyDecision } from '@a2m-protocol/sdk';

const client = createClient({
  baseUrl: process.env.A2M_BASE_URL!,
  token: process.env.A2M_AGENT_TOKEN!,
});

const reply = await client.authorize(
  {
    intent_id: crypto.randomUUID(),
    venue: 'okx',
    instrument: 'BTC-USDT',
    side: 'buy',
    qty: '0.01',
    order_type: 'limit',
    limit_price: '100000',
    time_in_force: 'gtc',
  },
  {
    captured_at: new Date().toISOString(),
    environment: 'paper',
    account_ref: 'external:paper-01',
    reference_price: '100000',
    available_margin_usd: '15000',
  }
);

const valid = await verifyDecision(reply.decision, await client.keys());
console.log(reply.status, reply.decision.decision.verdict, valid);
```

## Methods

- `check(intent)` — `POST /v2/finn/check` (dry-run pre-trade check)
- `place(intent)` — `POST /v2/orders` (managed authorize + execute)
- `getOrder(clientOrderId)` — `GET /v2/orders/{id}`
- `authorize(intent, snapshot)` — `POST /v2/finn/authorize` (keyless external authorization)
- `getDecision(decisionId)` — `GET /v2/finn/decisions/{id}`
- `getApproval(approvalId)` — `GET /v2/finn/approvals/{id}`
- `reportExecution(event)` — `POST /v2/finn/execution-reports`
- `keys()` — `GET /v2/trust/keys` (returns `PublicKey[]`)

## Error & status handling

- HTTP `200`, `202`, and `422` responses that contain a valid signed `decision` return normally so callers can inspect and verify rejected or pending decisions.
- HTTP `401`, `403`, `404`, `409`, `5xx`, malformed responses, `422` without a signed decision (such as `A2M_STALE_SNAPSHOT`), and network errors throw `A2MError`.
