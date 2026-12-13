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

const guardedPlace = createGuardHandler(client, {
  toIntent: mapBrokerInput,
  getSnapshot: readPaperSnapshot,
  execute: executePaper,
});
```

`createGuardHandler` authorizes via `client.authorize()`, verifies the Ed25519 signature via `client.keys()`, checks `client_hook` invariants and expiry, invokes `execute` at most once, and reports execution back via `client.reportExecution()`.
