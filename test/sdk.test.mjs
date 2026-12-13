import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { A2MError, createClient, verifyDecision } from '../packages/sdk/dist/index.js';

const fixture = JSON.parse(
  fs.readFileSync(new URL('../packages/core/fixtures/verify.json', import.meta.url), 'utf8')
);
const rejectFixture = fixture.edgeCases[0].signedDecision;

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

test('managed flow: check -> place -> getOrder, dynamic token, 202 unknown, and 409 conflict', async () => {
  const authSeen = {};
  let n = 0;

  const client = createClient({
    baseUrl: 'http://sim.local/',
    token: async () => `tok_${++n}`,
    fetch: async (url, init) => {
      const p = new URL(url).pathname;
      const body = init.body ? JSON.parse(init.body) : undefined;
      authSeen[p] = init.headers.authorization;

      if (p === '/v2/finn/check') {
        const d = structuredClone(fixture.signedDecision);
        d.decision.verdict = 'CHECK_PASS';
        delete d.decision.client_order_id;
        return json({ decision: d, shadow_hits: null });
      }
      if (p === '/v2/orders' && init.method === 'POST') {
        if (body.qty === '99') return json({ error: { code: 'A2M_INTENT_CONFLICT', message: 'conflict' } }, 409);
        if (body.qty === '77') return json({ status: 'unknown', client_order_id: 'cl_unknown_77', decision: fixture.signedDecision }, 202);
        return json({ decision: fixture.signedDecision, order: { client_order_id: 'cl_golden_sim_001', state: 'filled' } });
      }
      if (p === '/v2/orders/cl_golden_sim_001') return json({ order: { client_order_id: 'cl_golden_sim_001', state: 'filled' }, fills: [], tca: {} });
      if (p === '/v2/trust/keys') return json({ keys: fixture.trustedKeys });
      return json({ error: { code: 'NOT_FOUND', message: 'not found' } }, 404);
    },
  });

  const intent = { intent_id: 'int_1', venue: 'sim', instrument: 'AAPL', side: 'buy', qty: '2', order_type: 'market', time_in_force: 'day' };
  const preview = await client.check(intent);
  assert.equal(preview.decision.decision.verdict, 'CHECK_PASS');
  assert.equal(preview.order, undefined);

  const placed = await client.place(intent);
  assert.equal(placed.order.client_order_id, 'cl_golden_sim_001');
  assert.equal(await verifyDecision(placed.decision, await client.keys()), true);
  assert.equal(authSeen['/v2/trust/keys'], undefined);
  assert.equal((await client.getOrder('cl_golden_sim_001')).order.state, 'filled');

  const unknown = await client.place({ ...intent, intent_id: 'int_77', qty: '77' });
  assert.equal(unknown.status, 'unknown');
  assert.equal(unknown.client_order_id, 'cl_unknown_77');

  await assert.rejects(
    () => client.place({ ...intent, qty: '99' }),
    (err) => err instanceof A2MError && err.status === 409 && err.code === 'A2M_INTENT_CONFLICT'
  );
});

test('external flow & HTTP error hardening: 422 signed REJECT, 422 stale, non-JSON 200, interrupted body, bad ack', async () => {
  const client = createClient({
    baseUrl: 'http://ext.local',
    token: 'agt_tok',
    fetch: async (url, init) => {
      const p = new URL(url).pathname;
      const body = init.body ? JSON.parse(init.body) : undefined;
      if (p === '/v2/finn/authorize') {
        if (body.external_snapshot.captured_at === '2020-01-01T00:00:00Z') {
          return json({ error: { code: 'A2M_STALE_SNAPSHOT', message: 'stale' } }, 422);
        }
        return json({ status: 'rejected', decision: rejectFixture, error: { code: 'A2M_MAX_ORDER_NOTIONAL', message: 'cap' } }, 422);
      }
      if (p === '/v2/finn/execution-reports') {
        if (body.event_id === 'ev_bad_ack') return json({ accepted: false });
        return json({ accepted: true, event_id: body.event_id });
      }
      if (p === '/v2/orders/non_json') return new Response('<html>proxy ok</html>', { status: 200 });
      if (p === '/v2/orders/broken_stream') {
        return { status: 200, ok: true, text: async () => { throw new TypeError('terminated'); } };
      }
      if (p === '/v2/trust/keys') return json({ keys: fixture.trustedKeys });
      return json({ error: { code: 'NOT_FOUND', message: 'not found' } }, 404);
    },
  });

  const intent = { intent_id: 'int_ext', venue: 'okx', instrument: 'BTC-USDT', side: 'buy', qty: '0.05', order_type: 'limit', limit_price: '100000', time_in_force: 'gtc' };
  const rej = await client.authorize(intent, { captured_at: new Date().toISOString() });
  assert.equal(rej.decision.decision.verdict, 'REJECT');
  assert.equal(await verifyDecision(rej.decision, await client.keys()), true);

  await assert.rejects(
    () => client.authorize(intent, { captured_at: '2020-01-01T00:00:00Z' }),
    (err) => err instanceof A2MError && err.status === 422 && err.code === 'A2M_STALE_SNAPSHOT'
  );

  // HTTP 200 non-JSON must throw A2MError, never return a raw string
  await assert.rejects(
    () => client.getOrder('non_json'),
    (err) => err instanceof A2MError && err.status === 200 && err.code === 'A2M_INVALID_JSON'
  );

  // Interrupted body stream must wrap into A2MError
  await assert.rejects(
    () => client.getOrder('broken_stream'),
    (err) => err instanceof A2MError && err.code === 'A2M_RESPONSE_READ_ERROR' && err.cause instanceof TypeError
  );

  const baseEvent = {
    event_id: 'ev_ok',
    type: 'order_acked',
    state: 'working',
    client_order_id: 'cl_1',
    account_key: { venue: 'okx', environment: 'paper', account_ref: 'external:agt_demo' },
    venue_ts: new Date().toISOString(),
    received_at: new Date().toISOString(),
  };
  assert.deepEqual(await client.reportExecution(baseEvent), { accepted: true, event_id: 'ev_ok' });

  await assert.rejects(
    () => client.reportExecution({ ...baseEvent, event_id: 'ev_bad_ack' }),
    (err) => err instanceof A2MError && err.code === 'A2M_INVALID_RESPONSE'
  );
});
