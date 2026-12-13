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

function decimalsEqual(a: string | undefined, b: string | undefined): boolean {
  if (a === undefined && b === undefined) return true;
  if (a === undefined || b === undefined) return false;
  const na = Number(a);
  const nb = Number(b);
  if (Number.isFinite(na) && Number.isFinite(nb)) {
    return na === nb;
  }
  return a.trim() === b.trim();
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
  if (snapshot.account_ref && d.account_key.account_ref !== snapshot.account_ref) {
    throw new Error(
      `Decision account_ref "${d.account_key.account_ref}" does not match snapshot "${snapshot.account_ref}"`
    );
  }
  if (snapshot.environment && d.account_key.environment !== snapshot.environment) {
    throw new Error(
      `Decision environment "${d.account_key.environment}" does not match snapshot "${snapshot.environment}"`
    );
  }
  if (intent.limit_price !== undefined && !decimalsEqual(d.limit_price, intent.limit_price)) {
    throw new Error(`Decision limit_price "${d.limit_price}" does not match "${intent.limit_price}"`);
  }
  if (d.verdict === 'ACCEPT' && intent.qty !== undefined && !decimalsEqual(d.qty, intent.qty)) {
    throw new Error(`Decision qty "${d.qty}" does not match requested "${intent.qty}"`);
  }
  if (d.verdict === 'RESIZE') {
    if (!d.qty) {
      throw new Error('RESIZE decision is missing signed qty');
    }
    if (intent.qty !== undefined && !decimalsEqual(d.requested_qty, intent.qty)) {
      throw new Error(`RESIZE requested_qty "${d.requested_qty}" does not match "${intent.qty}"`);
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
        const intent = toIntent(args);
        const result = await client.check(intent);
        return formatCheckResult(result);
      } catch (err) {
        return formatErrorResult(err);
      }
    },

    async place(args: Args): Promise<McpToolResult> {
      try {
        const intent = toIntent(args);
        const result = await client.place(intent);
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
 * enforces client-hook invariants, invokes `execute` at most once, and reports execution back to A2M.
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
