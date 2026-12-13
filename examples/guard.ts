import {
  createClient,
  verifyDecision,
  type ExecutionReport,
  type ExternalSnapshot,
  type OrderIntent,
} from '@a2m-protocol/sdk';
import { assertClientHookDecision } from '@a2m-protocol/mcp';

const baseUrl = process.env.A2M_BASE_URL;
const token = process.env.A2M_AGENT_TOKEN;
if (!baseUrl || !token) {
  console.error('Set A2M_BASE_URL and A2M_AGENT_TOKEN (pointing at a local test A2M server).');
  process.exit(1);
}

const client = createClient({ baseUrl, token });

const intent: OrderIntent = {
  intent_id: crypto.randomUUID(),
  venue: 'okx',
  instrument: 'BTC-USDT',
  side: 'buy',
  qty: '0.01',
  order_type: 'limit',
  limit_price: '100000',
  time_in_force: 'gtc',
};

const snapshot: ExternalSnapshot = {
  captured_at: new Date().toISOString(),
  environment: 'paper',
  account_ref: 'external:paper-01',
  reference_price: '100000',
  equity_usd: '15000',
  available_margin_usd: '15000',
  open_orders_count: 0,
  current_position_qty: '0',
  working_buy_qty: '0',
  working_sell_qty: '0',
};

async function readApproval(approvalId: string) {
  const { approval } = await client.getApproval(approvalId);
  if (approval.status !== 'approved' || !approval.decision_id) {
    return { approval };
  }
  const { decision } = await client.getDecision(approval.decision_id);
  return { approval, decision };
}

const reply = await client.authorize(intent, snapshot);
const signed = reply.decision;
const d = signed.decision;

if (!(await verifyDecision(signed, await client.keys()))) {
  throw new Error('Decision signature invalid');
}

if (d.verdict === 'ACCEPT' || d.verdict === 'RESIZE') {
  assertClientHookDecision(d, intent, snapshot);
  // Simulated external venue execution (never contacts live OKX in this example)
  const event: ExecutionReport = {
    event_id: `ev_${crypto.randomUUID()}`,
    type: 'order_acked',
    state: 'working',
    client_order_id: d.client_order_id,
    account_key: d.account_key,
    venue_order_id: `sim_ord_${Date.now()}`,
    venue_ts: new Date().toISOString(),
    received_at: new Date().toISOString(),
  };
  const ack = await client.reportExecution(event);
  console.log('executed & reported:', ack.accepted, ack.event_id);
} else if (d.verdict === 'PENDING_APPROVAL' && d.approval_id) {
  console.log('pending approval:', await readApproval(d.approval_id));
} else {
  console.log('blocked:', d.verdict, d.code, d.message);
}
