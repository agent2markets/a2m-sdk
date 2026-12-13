# `@a2m-protocol/mcp`

MCP tool handler factories for connecting an existing MCP Server to any **A2M** service (or FinaiWay).

- **Target audience**: Developers who maintain their own MCP Server and want to map existing tool inputs into A2M managed execution or keyless pre-trade guard authorization.
- If you simply want to connect Claude, Cursor, or Codex directly to FinaiWay's hosted MCP, use `https://api.finaiway.com/mcp` without installing this package.

## Install

```bash
npm install @a2m-protocol/mcp @a2m-protocol/sdk
```

## Example 1: Managed execution (`createOrderHandlers`)

```ts
import { createClient } from '@a2m-protocol/sdk';
import { createOrderHandlers } from '@a2m-protocol/mcp';

const client = createClient({
  baseUrl: process.env.A2M_BASE_URL!,
  token: process.env.A2M_AGENT_TOKEN!,
});

const handlers = createOrderHandlers(client, (a: { requestId: string; symbol: string; quantity: string }) => ({
  intent_id: a.requestId,
  venue: 'sim',
  instrument: a.symbol,
  side: 'buy',
  qty: a.quantity,
  order_type: 'market',
  time_in_force: 'day',
}));

// Register handlers.check and handlers.place on your MCP server
```

## Example 2: Keyless pre-trade guard (`createGuardHandler`)

```ts
import { createGuardHandler } from '@a2m-protocol/mcp';

const seenOrders = new Map<string, ExecutionReport>();

const guardedPlace = createGuardHandler(client, {
  toIntent: mapBrokerInput,
  getSnapshot: readPaperSnapshot,
  execute: async (approved) => {
    const existing = seenOrders.get(approved.client_order_id);
    if (existing) return existing;
    const report = await executePaper(approved);
    seenOrders.set(approved.client_order_id, report);
    return report;
  },
});
```

## Execution & Idempotency Guarantees

- `createGuardHandler` authorizes via `client.authorize()`, verifies the Ed25519 signature via `client.keys()`, checks `client_hook` invariants (account, terms, exact decimal qty/price, RESIZE bounds, expiry), invokes `execute` **at most once per handler invocation**, and reports the resulting `ExecutionReport` via `client.reportExecution()`.
- **Cross-call deduplication is the host executor's responsibility**: replaying the same `intent_id` returns the same signed `client_order_id` from A2M; always pass `approved.client_order_id` as the venue/OMS idempotency key (as shown above) so repeated tool calls cannot double-fill.
- Tool output keeps authorization (`verdict`), venue order outcome (`order_state`, `report`), and A2M acknowledgement (`ack`) separate—a venue `rejected` report returns `isError: true` even though pre-trade authorization was `ACCEPT`.
