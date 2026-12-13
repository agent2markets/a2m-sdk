import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { signDecision } from '../packages/core/dist/index.js';
import { createClient } from '../packages/sdk/dist/index.js';
import {
  assertClientHookDecision,
  compareDecimals,
  createGuardHandler,
  createOrderHandlers,
} from '../packages/mcp/dist/index.js';

const fixture = JSON.parse(
  fs.readFileSync(new URL('../packages/core/fixtures/verify.json', import.meta.url), 'utf8')
);
const baseExtDecision = fixture.edgeCases[0].signedDecision.decision;

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function makeSigner() {
  const kp = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
  const pubHex = Buffer.from(await crypto.subtle.exportKey('raw', kp.publicKey)).toString('hex');
  return {
    privateKey: kp.privateKey,
    keyId: pubHex.slice(0, 16),
    publicKey: { key_id: pubHex.slice(0, 16), algorithm: 'Ed25519', public_key: pubHex },
  };
}

function buildDecision(keyId, overrides) {
  const d = structuredClone(baseExtDecision);
  d.key_id = keyId;
  d.verdict = 'ACCEPT';
  d.enforcement = 'client_hook';
  d.client_order_id = 'cl_guard_1';
  d.qty = '0.01';
  d.limit_price = '100000';
  d.account_key = { venue: 'okx', environment: 'paper', account_ref: 'external:paper-01' };
  delete d.code;
  delete d.message;
  d.issued_at = new Date().toISOString();
  d.expires_at = new Date(Date.now() + 60_000).toISOString();
  return Object.assign(d, overrides);
}

test('exact decimal comparison, RESIZE downward enforcement, and default account_ref matching', () => {
  assert.equal(compareDecimals('0.0100', '0.01'), 0);
  assert.equal(compareDecimals('10000000.000000001', '10000000.000000002'), -1);

  const intent = {
    intent_id: 'int_1',
    venue: 'okx',
    instrument: 'BTC-USDT',
    side: 'buy',
    qty: '2',
    order_type: 'limit',
    limit_price: '10000000.000000001',
    time_in_force: 'gtc',
    reduce_only: false,
  };

  // High-precision price mismatch must fail
  const badPrice = buildDecision('k1', { intent_id: 'int_1', qty: '2', limit_price: '10000000.000000002' });
  assert.throws(
    () => assertClientHookDecision(badPrice, intent, { captured_at: new Date().toISOString(), account_ref: 'external:paper-01' }),
    /limit_price/
  );

  // Upward RESIZE (requested 2 -> signed 5) must fail
  const upwardResize = buildDecision('k1', {
    intent_id: 'int_1',
    verdict: 'RESIZE',
    requested_qty: '2',
    qty: '5',
    limit_price: '10000000.000000001',
  });
  assert.throws(
    () => assertClientHookDecision(upwardResize, intent, { captured_at: new Date().toISOString(), account_ref: 'external:paper-01' }),
    /smaller than requested/
  );

  // Downward RESIZE (requested 2 -> signed 0.5) passes
  const goodResize = buildDecision('k1', {
    intent_id: 'int_1',
    verdict: 'RESIZE',
    requested_qty: '2',
    qty: '0.5',
    limit_price: '10000000.000000001',
  });
  assertClientHookDecision(goodResize, intent, { captured_at: new Date().toISOString(), account_ref: 'external:paper-01' });

  // Omitted account_ref expects default "external:<agent_id>"; cached "external:paper-01" must fail
  const cachedOtherAcct = buildDecision('k1', {
    intent_id: 'int_1',
    qty: '2',
    limit_price: '10000000.000000001',
    agent_id: 'agt_okx_local',
    account_key: { venue: 'okx', environment: 'paper', account_ref: 'external:paper-01' },
  });
  assert.throws(
    () => assertClientHookDecision(cachedOtherAcct, intent, { captured_at: new Date().toISOString() }),
    /account_ref/
  );
});

test('createGuardHandler handles venue rejection, account mismatch, RESIZE qty, and reportExecution failure', async () => {
  const signer = await makeSigner();
  const signedByIntent = {
    int_venue_rej: await signDecision(buildDecision(signer.keyId, { intent_id: 'int_venue_rej', client_order_id: 'cl_rej' }), signer.privateKey),
    int_resize_ok: await signDecision(
      buildDecision(signer.keyId, {
        intent_id: 'int_resize_ok',
        verdict: 'RESIZE',
        requested_qty: '0.05',
        qty: '0.02',
        client_order_id: 'cl_rsz',
      }),
      signer.privateKey
    ),
    int_report_fail: await signDecision(buildDecision(signer.keyId, { intent_id: 'int_report_fail', client_order_id: 'cl_rep_fail' }), signer.privateKey),
    int_acct_drift: await signDecision(
      buildDecision(signer.keyId, {
        intent_id: 'int_acct_drift',
        agent_id: 'agt_demo',
        account_key: { venue: 'okx', environment: 'paper', account_ref: 'external:paper-01' },
      }),
      signer.privateKey
    ),
  };

  const client = createClient({
    baseUrl: 'http://guard.local',
    token: 'agt_tok',
    fetch: async (url, init) => {
      const p = new URL(url).pathname;
      const body = init.body ? JSON.parse(init.body) : undefined;
      if (p === '/v2/trust/keys') return json({ keys: [signer.publicKey] });
      if (p === '/v2/finn/authorize') return json({ status: 'approved', decision: signedByIntent[body.intent.intent_id] });
      if (p === '/v2/finn/execution-reports') {
        if (body.client_order_id === 'cl_rep_fail') {
          return json({ error: { code: 'A2M_UNAVAILABLE', message: 'db down' } }, 503);
        }
        return json({ accepted: true, event_id: body.event_id });
      }
      return json({ error: { code: 'NOT_FOUND', message: 'not found' } }, 404);
    },
  });

  const executedQtys = [];
  const guarded = createGuardHandler(client, {
    toIntent: (a) => ({
      intent_id: a.id,
      venue: 'okx',
      instrument: 'BTC-USDT',
      side: 'buy',
      qty: a.qty,
      order_type: 'limit',
      limit_price: '100000',
      time_in_force: 'gtc',
    }),
    getSnapshot: async (intent) => ({
      captured_at: new Date().toISOString(),
      environment: 'paper',
      ...(intent.intent_id === 'int_acct_drift' ? {} : { account_ref: 'external:paper-01' }),
      reference_price: '100000',
      available_margin_usd: '15000',
    }),
    execute: async (approved) => {
      executedQtys.push(approved.qty);
      if (approved.client_order_id === 'cl_rej') {
        return {
          event_id: 'ev_venue_rej',
          type: 'order_rejected',
          state: 'rejected',
          reason: 'paper rejection',
          client_order_id: approved.client_order_id,
          account_key: approved.account_key,
          venue_ts: new Date().toISOString(),
          received_at: new Date().toISOString(),
        };
      }
      return {
        event_id: `ev_${approved.client_order_id}`,
        type: 'order_acked',
        state: 'working',
        client_order_id: approved.client_order_id,
        account_key: approved.account_key,
        venue_order_id: 'ord_1',
        venue_ts: new Date().toISOString(),
        received_at: new Date().toISOString(),
      };
    },
  });

  // 1. Venue rejects order -> MUST return isError: true and order_state: 'rejected' (never 'executed')
  const venueRej = await guarded({ id: 'int_venue_rej', qty: '0.01' });
  assert.equal(venueRej.isError, true);
  assert.equal(venueRej.structuredContent.verdict, 'ACCEPT');
  assert.equal(venueRej.structuredContent.order_state, 'rejected');
  assert.equal(venueRej.structuredContent.ack.accepted, true);
  assert.match(venueRej.content[0].text, /Venue rejected order/);

  // 2. Account mismatch (omitted account_ref expects external:agt_demo, got external:paper-01) -> 0 execute calls
  const countBeforeDrift = executedQtys.length;
  const drift = await guarded({ id: 'int_acct_drift', qty: '0.01' });
  assert.equal(drift.isError, true);
  assert.equal(drift.structuredContent.error.code, 'A2M_DECISION_MISMATCH');
  assert.equal(executedQtys.length, countBeforeDrift);

  // 3. RESIZE 0.05 -> 0.02 passes final resized qty '0.02' into execute
  const rsz = await guarded({ id: 'int_resize_ok', qty: '0.05' });
  assert.equal(rsz.isError, undefined);
  assert.equal(rsz.structuredContent.verdict, 'RESIZE');
  assert.equal(rsz.structuredContent.order_state, 'working');
  assert.equal(executedQtys.at(-1), '0.02');

  // 4. Execute succeeds but reportExecution fails -> preserves original report & event_id for replay
  const repFail = await guarded({ id: 'int_report_fail', qty: '0.01' });
  assert.equal(repFail.isError, true);
  assert.equal(repFail.structuredContent.report.event_id, 'ev_cl_rep_fail');
  assert.equal(repFail.structuredContent.error.code, 'A2M_REPORT_FAILED');
});

test('createOrderHandlers delegates only to place on submission', async () => {
  const paths = [];
  const client = createClient({
    baseUrl: 'http://sim.local',
    token: 'agt_tok',
    fetch: async (url) => {
      paths.push(new URL(url).pathname);
      return json({ decision: fixture.signedDecision, order: { client_order_id: 'cl_1', state: 'filled' } });
    },
  });
  const handlers = createOrderHandlers(client, (a) => ({
    intent_id: a.requestId,
    venue: 'sim',
    instrument: a.symbol,
    side: 'buy',
    qty: a.quantity,
    order_type: 'market',
    time_in_force: 'day',
  }));
  const res = await handlers.place({ requestId: 'int_1', symbol: 'AAPL', quantity: '2' });
  assert.deepEqual(paths, ['/v2/orders']);
  assert.equal(res.isError, undefined);
  assert.equal(res.structuredContent.client_order_id, 'cl_1');
});
