import {
  verifyDecision,
  type Client,
  type Decision,
  type ExecutionReport,
  type ExternalSnapshot,
  type OrderIntent,
} from '@a2m-protocol/sdk';
import {
  formatCheckResult,
  formatErrorResult,
  formatGuardOutcome,
  formatPlaceResult,
  type McpToolResult,
} from './result.js';

export type ApprovedDecision = Decision & {
  verdict: 'ACCEPT' | 'RESIZE';
  client_order_id: string;
};

export interface GuardOptions<Args> {
  toIntent: (args: Args) => OrderIntent;
  getSnapshot: (intent: OrderIntent) => Promise<ExternalSnapshot>;
  execute: (approved: ApprovedDecision) => Promise<ExecutionReport>;
  now?: () => number;
}

const DECIMAL_RE = /^([+-]?)(\d+)(?:\.(\d+))?$/;

function parseDecimalParts(raw: string): { neg: boolean; intPart: string; fracPart: string } {
  const m = DECIMAL_RE.exec(raw.trim());
  if (!m) {
    throw new Error(`Invalid decimal string: "${raw}"`);
  }
  const intPart = m[2].replace(/^0+(?=\d)/, '');
  const fracPart = (m[3] ?? '').replace(/0+$/, '');
  const isZero = intPart === '0' && fracPart === '';
  return { neg: !isZero && m[1] === '-', intPart, fracPart };
}

/**
 * Exact arbitrary-precision decimal comparison (e.g. "0.0100" == "0.01",
 * "10000000.000000001" < "10000000.000000002").
 */
export function compareDecimals(a: string, b: string): -1 | 0 | 1 {
  const pa = parseDecimalParts(a);
  const pb = parseDecimalParts(b);
  const scale = Math.max(pa.fracPart.length, pb.fracPart.length);
  const va =
    BigInt(pa.intPart + pa.fracPart.padEnd(scale, '0')) * (pa.neg ? -1n : 1n);
  const vb =
    BigInt(pb.intPart + pb.fracPart.padEnd(scale, '0')) * (pb.neg ? -1n : 1n);
  if (va < vb) return -1;
  if (va > vb) return 1;
  return 0;
}

function decimalsEqual(a: string | undefined, b: string | undefined): boolean {
  if (a === undefined && b === undefined) return true;
  if (a === undefined || b === undefined) return false;
  return compareDecimals(a, b) === 0;
}

export function assertClientHookDecision(
  d: Decision,
  intent: OrderIntent,
  snapshot: ExternalSnapshot,
  nowMs: number = Date.now()
): asserts d is ApprovedDecision {
  if (d.verdict !== 'ACCEPT' && d.verdict !== 'RESIZE') {
    throw new Error(`Decision verdict "${d.verdict}" is not executable`);
  }
  if (d.enforcement !== 'client_hook') {
    throw new Error(`Expected enforcement "client_hook", received "${d.enforcement}"`);
  }
  if (!d.client_order_id || !d.client_order_id.trim()) {
    throw new Error('Executable decision is missing client_order_id');
  }
  const expiresAtMs = Date.parse(d.expires_at);
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs) {
    throw new Error(`Decision expired at ${d.expires_at}`);
  }
  if (d.intent_id !== intent.intent_id) {
    throw new Error(`Decision intent_id "${d.intent_id}" does not match "${intent.intent_id}"`);
  }
  if (d.account_key.venue.toLowerCase() !== intent.venue.toLowerCase()) {
    throw new Error(`Decision venue "${d.account_key.venue}" does not match "${intent.venue}"`);
  }

  // Match Go authorize_external.go default account_ref rule: omitted -> "external:<agent_id>"
  const expectedAccountRef = snapshot.account_ref?.trim() || `external:${d.agent_id}`;
  if (d.account_key.account_ref !== expectedAccountRef) {
    throw new Error(
      `Decision account_ref "${d.account_key.account_ref}" does not match expected "${expectedAccountRef}"`
    );
  }
  if (snapshot.environment && d.account_key.environment !== snapshot.environment) {
    throw new Error(
      `Decision environment "${d.account_key.environment}" does not match snapshot "${snapshot.environment}"`
    );
  }

  if (d.instrument.toUpperCase() !== intent.instrument.toUpperCase()) {
    throw new Error(`Decision instrument "${d.instrument}" does not match "${intent.instrument}"`);
  }
  if (intent.side && d.side !== intent.side) {
    throw new Error(`Decision side "${d.side}" does not match "${intent.side}"`);
  }
  if (d.order_type !== intent.order_type) {
    throw new Error(`Decision order_type "${d.order_type}" does not match "${intent.order_type}"`);
  }
  if (d.time_in_force !== intent.time_in_force) {
    throw new Error(`Decision time_in_force "${d.time_in_force}" does not match "${intent.time_in_force}"`);
  }
  if (intent.reduce_only !== undefined && d.reduce_only !== intent.reduce_only) {
    throw new Error(`Decision reduce_only=${d.reduce_only} does not match ${intent.reduce_only}`);
  }
  if (intent.margin_mode && d.margin_mode !== intent.margin_mode) {
    throw new Error(`Decision margin_mode "${d.margin_mode}" does not match "${intent.margin_mode}"`);
  }

  for (const [field, reqVal, decVal] of [
    ['limit_price', intent.limit_price, d.limit_price],
    ['stop_price', intent.stop_price, d.stop_price],
    ['trail_price', intent.trail_price, d.trail_price],
    ['trail_percent', intent.trail_percent, d.trail_percent],
    ['leverage', intent.leverage, d.leverage],
  ] as const) {
    if (reqVal !== undefined && !decimalsEqual(decVal, reqVal)) {
      throw new Error(`Decision ${field} "${decVal}" does not match requested "${reqVal}"`);
    }
  }

  if (d.verdict === 'ACCEPT') {
    if (intent.qty !== undefined && !decimalsEqual(d.qty, intent.qty)) {
      throw new Error(`Decision qty "${d.qty}" does not match requested "${intent.qty}"`);
    }
    if (intent.notional !== undefined && !decimalsEqual(d.notional, intent.notional)) {
      throw new Error(`Decision notional "${d.notional}" does not match requested "${intent.notional}"`);
    }
  } else {
    // RESIZE: signed qty must be strictly positive and strictly smaller than requested qty
    if (!d.qty || compareDecimals(d.qty, '0') <= 0) {
      throw new Error(`RESIZE decision qty "${d.qty}" must be positive`);
    }
    if (intent.qty !== undefined) {
      if (!decimalsEqual(d.requested_qty, intent.qty)) {
        throw new Error(`RESIZE requested_qty "${d.requested_qty}" does not match "${intent.qty}"`);
      }
      if (compareDecimals(d.qty, intent.qty) >= 0) {
        throw new Error(`RESIZE qty "${d.qty}" must be smaller than requested "${intent.qty}"`);
      }
    }
    if (intent.notional !== undefined && d.notional !== undefined) {
      if (compareDecimals(d.notional, '0') <= 0 || compareDecimals(d.notional, intent.notional) > 0) {
        throw new Error(`RESIZE notional "${d.notional}" must be positive and <= "${intent.notional}"`);
      }
    }
  }
}

/**
 * Managed execution handlers: delegates pre-trade check and order submission directly to A2M / FinaiWay.
 * Never invokes a separate local broker executor.
 */
export function createOrderHandlers<Args>(
  client: Pick<Client, 'check' | 'place'>,
  toIntent: (args: Args) => OrderIntent
): {
  check: (args: Args) => Promise<McpToolResult>;
  place: (args: Args) => Promise<McpToolResult>;
} {
  return {
    async check(args: Args): Promise<McpToolResult> {
      try {
        const result = await client.check(toIntent(args));
        return formatCheckResult(result);
      } catch (err) {
        return formatErrorResult(err);
      }
    },

    async place(args: Args): Promise<McpToolResult> {
      try {
        const result = await client.place(toIntent(args));
        return formatPlaceResult(result);
      } catch (err) {
        return formatErrorResult(err);
      }
    },
  };
}

/**
 * Keyless pre-trade guard handler: keeps venue keys and order execution inside the host MCP server.
 * Authorizes via `client.authorize`, verifies the Ed25519 signature against `client.keys()`,
 * enforces client-hook invariants, invokes `execute` at most once per handler call, and reports
 * execution back to A2M. Cross-call idempotency is the host executor's responsibility keyed by
 * `approved.client_order_id`.
 */
export function createGuardHandler<Args>(
  client: Pick<Client, 'authorize' | 'keys' | 'reportExecution'>,
  options: GuardOptions<Args>
): (args: Args) => Promise<McpToolResult> {
  return async function guardedHandler(args: Args): Promise<McpToolResult> {
    let intent: OrderIntent;
    let snapshot: ExternalSnapshot;
    try {
      intent = options.toIntent(args);
      snapshot = await options.getSnapshot(intent);
    } catch (err) {
      return formatErrorResult(err, 'A2M_INVALID_INPUT');
    }

    let reply;
    let trustedKeys;
    try {
      reply = await client.authorize(intent, snapshot);
      trustedKeys = await client.keys();
    } catch (err) {
      return formatErrorResult(err);
    }

    const signedDecision = reply.decision;
    let signatureValid: boolean;
    try {
      signatureValid = await verifyDecision(signedDecision, trustedKeys);
    } catch (err) {
      return formatErrorResult(err, 'A2M_VERIFY_ERROR');
    }

    if (!signatureValid) {
      return formatErrorResult(
        new Error(`Decision signature verification failed for decision_id=${signedDecision.decision.decision_id}`),
        'A2M_INVALID_SIGNATURE'
      );
    }

    const d = signedDecision.decision;
    if (d.verdict !== 'ACCEPT' && d.verdict !== 'RESIZE') {
      return formatGuardOutcome({ signedDecision });
    }

    try {
      assertClientHookDecision(d, intent, snapshot, options.now ? options.now() : Date.now());
    } catch (err) {
      return formatErrorResult(err, 'A2M_DECISION_MISMATCH');
    }

    let report: ExecutionReport;
    try {
      report = await options.execute(d);
    } catch (executeError) {
      return formatGuardOutcome({ signedDecision, executeError });
    }

    try {
      const ack = await client.reportExecution(report);
      return formatGuardOutcome({ signedDecision, report, ack });
    } catch (reportError) {
      return formatGuardOutcome({ signedDecision, report, reportError });
    }
  };
}
