import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { createClient, type ExecutionReport, type ExternalSnapshot, type OrderIntent } from '@a2m-protocol/sdk';
import { createGuardHandler, createOrderHandlers } from '@a2m-protocol/mcp';
import { z } from 'zod';

const baseUrl = process.env.A2M_BASE_URL ?? 'http://127.0.0.1:7410';
const token = process.env.A2M_AGENT_TOKEN ?? 'test-agent-token';
const client = createClient({ baseUrl, token });

const server = new McpServer({ name: 'example-a2m-mcp', version: '0.1.0' });

const managedSchema = {
  requestId: z.string(),
  symbol: z.string(),
  quantity: z.string(),
};

type ManagedArgs = { requestId: string; symbol: string; quantity: string };

const managed = createOrderHandlers(client, (a: ManagedArgs): OrderIntent => ({
  intent_id: a.requestId,
  venue: 'sim',
  instrument: a.symbol,
  side: 'buy',
  qty: a.quantity,
  order_type: 'market',
  time_in_force: 'day',
}));

server.registerTool('preview_order', { inputSchema: managedSchema }, managed.check);
server.registerTool('place_order', { inputSchema: managedSchema }, managed.place);

const guardedSchema = {
  requestId: z.string(),
  symbol: z.string(),
  quantity: z.string(),
  limitPrice: z.string(),
};

type GuardedArgs = { requestId: string; symbol: string; quantity: string; limitPrice: string };

const executedOrders = new Map<string, ExecutionReport>();

const guardedPlace = createGuardHandler(client, {
  toIntent: (a: GuardedArgs): OrderIntent => ({
    intent_id: a.requestId,
    venue: 'okx',
    instrument: a.symbol,
    side: 'buy',
    qty: a.quantity,
    order_type: 'limit',
    limit_price: a.limitPrice,
    time_in_force: 'gtc',
  }),
  getSnapshot: async (): Promise<ExternalSnapshot> => ({
    captured_at: new Date().toISOString(),
    environment: 'paper',
    account_ref: 'external:paper-01',
    reference_price: '100000',
    equity_usd: '15000',
    available_margin_usd: '15000',
  }),
  execute: async (approved): Promise<ExecutionReport> => {
    // Deduplicate cross-call retries in the host executor using signed client_order_id
    const existing = executedOrders.get(approved.client_order_id);
    if (existing) return existing;

    const report: ExecutionReport = {
      event_id: `ev_${crypto.randomUUID()}`,
      type: 'order_acked',
      state: 'working',
      client_order_id: approved.client_order_id,
      account_key: approved.account_key,
      venue_order_id: `paper_${Date.now()}`,
      venue_ts: new Date().toISOString(),
      received_at: new Date().toISOString(),
    };
    executedOrders.set(approved.client_order_id, report);
    return report;
  },
});

server.registerTool('guarded_place_order', { inputSchema: guardedSchema }, guardedPlace);

export { server };
