# A2M TypeScript SDK (`a2m-sdk`)

Open-source TypeScript packages implementing the **Agent-to-Markets (A2M)** pre-trade safety, authorization, and cryptographic verification protocol ([a2m.dev](https://a2m.dev)).

Zero FinaiWay dependency—works with any self-hosted A2M-compatible server or offline verifier.

## Packages

| Package | Description |
|---|---|
| [`@a2m-protocol/core`](./packages/core) | Protocol types (`schema_version: 2`), Go-compatible canonical serialization, and zero-dependency Web Crypto Ed25519 sign/verify |
| [`@a2m-protocol/sdk`](./packages/sdk) | Vendor-neutral HTTP v2 client (`check`, `place`, `getOrder`, `authorize`, `getDecision`, `getApproval`, `reportExecution`, `keys`) |
| [`@a2m-protocol/mcp`](./packages/mcp) | MCP tool handler factories (`createOrderHandlers` and `createGuardHandler`) for existing MCP servers |

## Build & Test

```bash
npm install
npm run build
npm test
npm run typecheck
```

## License

Apache-2.0
