import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { A2MError, createClient, verifyDecision } from '../packages/sdk/dist/index.js';

const fixture = JSON.parse(
  fs.readFileSync(new URL('../packages/core/fixtures/verify.json', import.meta.url), 'utf8')
);
const rejectFixture = fixture.edgeCases[0].signedDecision;

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

test('managed flow: check -> place -> getOrder, dynamic token callback, 202 unknown, and 409 conflict', async () => {
  const calls = [];
  let tokenCounter = 0;

  const mockFetch = async (url, init) => {
    const parsedUrl = new URL(url);
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method: init.method, path: parsedUrl.pathname, auth: init.headers.authorization, body });

    if (parsedUrl.pathname === '/v2/finn/check') {
      const checkDec = structuredClone(fixture.signedDecision);
      checkDec.decision.verdict = 'CHECK_PASS';
      delete checkDec.decision.client_order_id;
      return jsonResponse(200, { decision: checkDec, shadow_hits: null });
    }
    if (parsedUrl.pathname === '/v2/orders' && init.method === 'POST') {
      if (body.qty === '99') {
        return jsonResponse(409, {
          error: { code: 'A2M_INTENT_CONFLICT', message: 'intent_id already used with different terms' },
        });
      }
      if (body.qty === '77') {
        return jsonResponse(202, {
          status: 'unknown',
          client_order_id: 'cl_unknown_77',
          decision: fixture.signedDecision,
          error: { code: 'A2M_OUTCOME_UNKNOWN', message: 'venue timeout' },
        });
      }
      return jsonResponse(200, {
        decision: fixture.signedDecision,
        order: {
          client_order_id: 'cl_golden_sim_001',
          decision_id: 'dec_golden_sim_001',
          intent_id: body.intent_id,
          state: 'filled',
          instrument: 'AAPL',
          side: 'buy',
          qty: '2',
        },
      });
    }
    if (parsedUrl.pathname === '/v2/orders/cl_golden_sim_001') {
      return jsonResponse(200, {
        order: { client_order_id: 'cl_golden_sim_001', state: 'filled' },
        fills: [],
        tca: {},
      });
    }
    if (parsedUrl.pathname === '/v2/trust/keys') {
      return jsonResponse(200, { keys: fixture.trustedKeys });
    }
    return jsonResponse(404, { error: { code: 'NOT_FOUND', message: 'not found' } });
  };

  const client = createClient({
    baseUrl: 'http://sim.local/',
    token: async () => `tok_${++tokenCounter}`,
    fetch: mockFetch,
  });

  const intent = {
    intent_id: 'int_same_1',
    venue: 'sim',
    instrument: 'AAPL',
    side: 'buy',
    qty: '2',
    order_type: 'market',
    time_in_force: 'day',
  };

  const preview = await client.check(intent);
  assert.equal(preview.decision.decision.verdict, 'CHECK_PASS');
  assert.equal(preview.order, undefined);

  const placed = await client.place(intent);
  assert.equal(placed.decision.decision.verdict, 'ACCEPT');
  assert.equal(placed.order.client_order_id, 'cl_golden_sim_001');

  const keys = await client.keys();
  assert.equal(await verifyDecision(placed.decision, keys), true);
  // keys() should not send Authorization header
  assert.equal(calls.find((c) => c.path === '/v2/trust/keys').auth, undefined);

  const detail = await client.getOrder('cl_golden_sim_001');
  assert.equal(detail.order.client_order_id, 'cl_golden_sim_001');

  // 202 unknown returns normally with client_order_id preserved
  const unknownRes = await client.place({ ...intent, intent_id: 'int_unknown_77', qty: '77' });
  assert.equal(unknownRes.status, 'unknown');
  assert.equal(unknownRes.client_order_id, 'cl_unknown_77');

  // 409 throws A2MError
  await assert.rejects(
    () => client.place({ ...intent, qty: '99' }),
    (err) => err instanceof A2MError && err.status === 409 && err.code === 'A2M_INTENT_CONFLICT'
  );
});

test('external keyless flow: 422 signed REJECT returns normally, 422 stale snapshot throws A2MError, reportExecution succeeds', async () => {
  const mockFetch = async (url, init) => {
    const parsedUrl = new URL(url);
    const body = init.body ? JSON.parse(init.body) : undefined;

    if (parsedUrl.pathname === '/v2/finn/authorize') {
      if (body.external_snapshot.captured_at === '2020-01-01T00:00:00Z') {
        return jsonResponse(422, {
          error: { code: 'A2M_STALE_SNAPSHOT', message: 'external_snapshot is stale' },
        });
      }
      return jsonResponse(422, {
        status: 'rejected',
        decision: rejectFixture,
        shadow_hits: null,
        error: { code: 'A2M_MAX_ORDER_NOTIONAL', message: 'exceeds cap' },
      });
    }
    if (parsedUrl.pathname === '/v2/finn/decisions/dec_golden_ext_002') {
      return jsonResponse(200, { decision: rejectFixture });
    }
    if (parsedUrl.pathname === '/v2/finn/approvals/apr_1') {
      return jsonResponse(200, {
        approval: {
          id: 'apr_1',
          tenant_id: 'tnt_demo',
          agent_id: 'agt_demo',
          status: 'approved',
          decision_id: 'dec_golden_ext_002',
          created_at: '2026-12-14T00:00:00Z',
          expires_at: '2026-12-14T00:05:00Z',
        },
      });
    }
    if (parsedUrl.pathname === '/v2/finn/execution-reports') {
      assert.equal(body.type, 'order_acked');
      assert.equal(body.client_order_id, 'cl_ext_1');
      return jsonResponse(200, { accepted: true, event_id: body.event_id });
    }
    if (parsedUrl.pathname === '/v2/trust/keys') {
      return jsonResponse(200, { keys: fixture.trustedKeys });
    }
    return jsonResponse(404, { error: { code: 'NOT_FOUND', message: 'not found' } });
  };

  const client = createClient({ baseUrl: 'http://ext.local', token: 'agt_tok', fetch: mockFetch });
  const intent = {
    intent_id: 'int_ext_1',
    venue: 'okx',
    instrument: 'BTC-USDT',
    side: 'buy',
    qty: '0.05',
    order_type: 'limit',
    limit_price: '100000.00',
    time_in_force: 'gtc',
  };

  // 422 with signed REJECT returns normally and verifies offline
  const rej = await client.authorize(intent, { captured_at: new Date().toISOString() });
  assert.equal(rej.status, 'rejected');
  assert.equal(rej.decision.decision.verdict, 'REJECT');
  assert.equal(rej.decision.decision.code, 'A2M_MAX_ORDER_NOTIONAL');
  assert.equal(await verifyDecision(rej.decision, await client.keys()), true);

  // 422 without signed decision (stale snapshot) throws A2MError
  await assert.rejects(
    () => client.authorize(intent, { captured_at: '2020-01-01T00:00:00Z' }),
    (err) => err instanceof A2MError && err.status === 422 && err.code === 'A2M_STALE_SNAPSHOT'
  );

  const decLookup = await client.getDecision('dec_golden_ext_002');
  assert.equal(decLookup.decision.decision.decision_id, 'dec_golden_ext_002');

  const aprLookup = await client.getApproval('apr_1');
  assert.equal(aprLookup.approval.status, 'approved');

  const ack = await client.reportExecution({
    event_id: 'ev_001',
    type: 'order_acked',
    state: 'working',
    client_order_id: 'cl_ext_1',
    account_key: { venue: 'okx', environment: 'paper', account_ref: 'external:agt_demo' },
    venue_order_id: 'ord_999',
    venue_ts: new Date().toISOString(),
    received_at: new Date().toISOString(),
  });
  assert.deepEqual(ack, { accepted: true, event_id: 'ev_001' });
});
