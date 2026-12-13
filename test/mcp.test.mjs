import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { signDecision } from '../packages/core/dist/index.js';
import { createClient } from '../packages/sdk/dist/index.js';
import { createGuardHandler, createOrderHandlers } from '../packages/mcp/dist/index.js';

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

async function makeFreshKeypair() {
  const kp = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
  const pubHex = Buffer.from(await crypto.subtle.exportKey('raw', kp.publicKey)).toString('hex');
  return { privateKey: kp.privateKey, keyId: pubHex.slice(0, 16), pubHex };
}

test('createOrderHandlers maps tool args and calls only place on submission', async () => {
  const paths = [];
  const client = createClient({
    baseUrl: 'http://sim.local',
    token: 'agt_tok',
    fetch: async (url) => {
      const p = new URL(url).pathname;
      paths.push(p);
      return jsonResponse(200, {
        decision: fixture.signedDecision,
        order: { client_order_id: 'cl_golden_sim_001', state: 'filled' },
      });
    },
  });

  const handlers = createOrderHandlers(client, (args) => ({
    intent_id: args.requestId,
    venue: 'sim',
    instrument: args.symbol,
    side: 'buy',
    qty: args.quantity,
    order_type: 'market',
    time_in_force: 'day',
  }));

  const res = await handlers.place({ requestId: 'int_1', symbol: 'AAPL', quantity: '2' });
  assert.deepEqual(paths, ['/v2/orders']);
  assert.equal(res.isError, undefined);
  assert.equal(res.structuredContent.client_order_id, 'cl_golden_sim_001');
  assert.equal(res.structuredContent.decision.signature, fixture.signedDecision.signature);
});

test('createGuardHandler blocks execute (0 calls) on signed REJECT, and executes + reports once on valid ACCEPT', async () => {
  const { privateKey, keyId, pubHex } = await makeFreshKeypair();
  const futureExpiry = new Date(Date.now() + 60_000).toISOString();

  const liveAcceptDecision = structuredClone(rejectFixture.decision);
  liveAcceptDecision.key_id = keyId;
  liveAcceptDecision.decision_id = 'dec_live_accept_1';
  liveAcceptDecision.intent_id = 'int_guard_ok';
  liveAcceptDecision.verdict = 'ACCEPT';
  liveAcceptDecision.enforcement = 'client_hook';
  liveAcceptDecision.client_order_id = 'cl_guard_ok_1';
  liveAcceptDecision.qty = '0.01';
  liveAcceptDecision.limit_price = '100000';
  liveAcceptDecision.account_key = { venue: 'okx', environment: 'paper', account_ref: 'external:paper-01' };
  delete liveAcceptDecision.code;
  delete liveAcceptDecision.message;
  liveAcceptDecision.issued_at = new Date().toISOString();
  liveAcceptDecision.expires_at = futureExpiry;
  const signedAccept = await signDecision(liveAcceptDecision, privateKey);

  const reportedEvents = [];
  const client = createClient({
    baseUrl: 'http://guard.local',
    token: 'agt_tok',
    fetch: async (url, init) => {
      const p = new URL(url).pathname;
      const body = init.body ? JSON.parse(init.body) : undefined;
      if (p === '/v2/trust/keys') {
        return jsonResponse(200, {
          keys: [
            ...fixture.trustedKeys,
            { key_id: keyId, algorithm: 'Ed25519', public_key: pubHex },
          ],
        });
      }
      if (p === '/v2/finn/authorize') {
        if (body.intent.intent_id === 'int_guard_reject') {
          return jsonResponse(422, {
            status: 'rejected',
            decision: rejectFixture,
            error: { code: 'A2M_MAX_ORDER_NOTIONAL', message: 'blocked' },
          });
        }
        return jsonResponse(200, { status: 'approved', decision: signedAccept });
      }
      if (p === '/v2/finn/execution-reports') {
        reportedEvents.push(body);
        return jsonResponse(200, { accepted: true, event_id: body.event_id });
      }
      return jsonResponse(404, { error: { code: 'NOT_FOUND', message: 'not found' } });
    },
  });

  let executeCalls = 0;
  const guardedPlace = createGuardHandler(client, {
    toIntent: (args) => ({
      intent_id: args.requestId,
      venue: 'okx',
      instrument: 'BTC-USDT',
      side: 'buy',
      qty: args.quantity,
      order_type: 'limit',
      limit_price: '100000',
      time_in_force: 'gtc',
    }),
    getSnapshot: async () => ({
      captured_at: new Date().toISOString(),
      environment: 'paper',
      account_ref: 'external:paper-01',
      reference_price: '100000',
    }),
    execute: async (approved) => {
      executeCalls++;
      return {
        event_id: `ev_exec_${executeCalls}`,
        type: 'order_acked',
        state: 'working',
        client_order_id: approved.client_order_id,
        account_key: approved.account_key,
        venue_order_id: 'sim_okx_1',
        venue_ts: new Date().toISOString(),
        received_at: new Date().toISOString(),
      };
    },
  });

  // 1. REJECT path -> execute must be called 0 times, reportExecution 0 times
  const rejRes = await guardedPlace({ requestId: 'int_guard_reject', quantity: '0.05' });
  assert.equal(rejRes.isError, true);
  assert.equal(rejRes.structuredContent.verdict, 'REJECT');
  assert.equal(rejRes.structuredContent.code, 'A2M_MAX_ORDER_NOTIONAL');
  assert.equal(executeCalls, 0);
  assert.equal(reportedEvents.length, 0);

  // 2. ACCEPT path -> execute called exactly once, reportExecution uses signed client_order_id
  const okRes = await guardedPlace({ requestId: 'int_guard_ok', quantity: '0.01' });
  assert.equal(okRes.isError, undefined);
  assert.equal(okRes.structuredContent.status, 'executed');
  assert.equal(okRes.structuredContent.client_order_id, 'cl_guard_ok_1');
  assert.equal(executeCalls, 1);
  assert.equal(reportedEvents.length, 1);
  assert.equal(reportedEvents[0].client_order_id, 'cl_guard_ok_1');
  assert.equal(reportedEvents[0].type, 'order_acked');
});
