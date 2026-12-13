import {
  A2MError,
  type DecisionResult,
  type ExecutionReport,
  type ExecutionReportAck,
  type PlaceResult,
  type SignedDecision,
} from '@a2m-protocol/sdk';

/**
 * Compatible with MCP Tools specification (2025-11-25) `CallToolResult`.
 */
export interface McpToolResult {
  [key: string]: unknown;
  content: Array<{ type: 'text'; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

function textResult(
  summary: string,
  structuredContent: Record<string, unknown>,
  isError = false
): McpToolResult {
  return {
    content: [{ type: 'text', text: summary }],
    structuredContent,
    ...(isError ? { isError: true } : {}),
  };
}

export function formatCheckResult(result: DecisionResult): McpToolResult {
  const d = result.decision.decision;
  const isError = d.verdict === 'REJECT';
  const summary =
    d.verdict === 'REJECT'
      ? `A2M check rejected (${d.code ?? 'A2M_REJECTED'}): ${d.message ?? 'order violates mandate'}`
      : d.verdict === 'PENDING_APPROVAL'
        ? `A2M check requires approval (decision_id=${d.decision_id}${d.approval_id ? `, approval_id=${d.approval_id}` : ''})`
        : `A2M check ${d.verdict} (decision_id=${d.decision_id})`;

  return textResult(
    summary,
    {
      verdict: d.verdict,
      decision_id: d.decision_id,
      ...(d.approval_id ? { approval_id: d.approval_id } : {}),
      ...(d.code ? { code: d.code } : {}),
      ...(d.message ? { message: d.message } : {}),
      decision: result.decision,
    },
    isError
  );
}

export function formatPlaceResult(result: PlaceResult): McpToolResult {
  const d = result.decision.decision;
  const orderId = result.order?.client_order_id ?? result.client_order_id ?? d.client_order_id;

  if (result.status === 'unknown') {
    return textResult(
      `A2M order outcome unknown — do not blindly retry; query getOrder(${orderId ?? 'unknown'})`,
      {
        status: 'unknown',
        verdict: d.verdict,
        decision_id: d.decision_id,
        ...(orderId ? { client_order_id: orderId } : {}),
        ...(result.error ? { error: result.error } : {}),
        decision: result.decision,
      },
      false
    );
  }

  if (d.verdict === 'REJECT') {
    return textResult(
      `A2M order rejected (${d.code ?? 'A2M_REJECTED'}): ${d.message ?? 'order violates mandate'}`,
      {
        verdict: d.verdict,
        decision_id: d.decision_id,
        ...(d.code ? { code: d.code } : {}),
        ...(d.message ? { message: d.message } : {}),
        decision: result.decision,
      },
      true
    );
  }

  if (d.verdict === 'PENDING_APPROVAL') {
    return textResult(
      `A2M order pending human approval (approval_id=${d.approval_id ?? 'unknown'}, decision_id=${d.decision_id})`,
      {
        status: 'pending_approval',
        verdict: d.verdict,
        decision_id: d.decision_id,
        ...(d.approval_id ? { approval_id: d.approval_id } : {}),
        decision: result.decision,
      },
      false
    );
  }

  return textResult(
    `A2M order ${d.verdict} (client_order_id=${orderId ?? 'n/a'}, state=${result.order?.state ?? 'submitted'})`,
    {
      verdict: d.verdict,
      decision_id: d.decision_id,
      ...(orderId ? { client_order_id: orderId } : {}),
      ...(result.order ? { order: result.order } : {}),
      decision: result.decision,
    },
    false
  );
}

export function formatGuardOutcome(params: {
  signedDecision: SignedDecision;
  report?: ExecutionReport;
  ack?: ExecutionReportAck;
  reportError?: unknown;
  executeError?: unknown;
}): McpToolResult {
  const d = params.signedDecision.decision;

  if (params.executeError !== undefined) {
    const msg =
      params.executeError instanceof Error ? params.executeError.message : String(params.executeError);
    return textResult(
      `External execution failed or timed out (client_order_id=${d.client_order_id ?? 'unknown'}): ${msg}. Reconcile with the venue before retrying.`,
      {
        status: 'execution_error',
        verdict: d.verdict,
        decision_id: d.decision_id,
        ...(d.client_order_id ? { client_order_id: d.client_order_id } : {}),
        error: { code: 'A2M_EXECUTION_ERROR', message: msg },
        decision: params.signedDecision,
      },
      true
    );
  }

  if (params.reportError !== undefined && params.report) {
    const msg =
      params.reportError instanceof Error ? params.reportError.message : String(params.reportError);
    return textResult(
      `Executed externally (client_order_id=${d.client_order_id ?? 'unknown'}) but reportExecution failed (${msg}). Replay reportExecution with event_id=${params.report.event_id} without re-executing.`,
      {
        status: 'report_pending',
        verdict: d.verdict,
        decision_id: d.decision_id,
        ...(d.client_order_id ? { client_order_id: d.client_order_id } : {}),
        report: params.report,
        error: { code: 'A2M_REPORT_FAILED', message: msg },
        decision: params.signedDecision,
      },
      true
    );
  }

  if (d.verdict === 'REJECT') {
    return textResult(
      `A2M guard rejected (${d.code ?? 'A2M_REJECTED'}): ${d.message ?? 'order violates mandate'}`,
      {
        status: 'rejected',
        verdict: d.verdict,
        decision_id: d.decision_id,
        ...(d.code ? { code: d.code } : {}),
        ...(d.message ? { message: d.message } : {}),
        decision: params.signedDecision,
      },
      true
    );
  }

  if (d.verdict === 'PENDING_APPROVAL') {
    return textResult(
      `A2M guard requires human approval (approval_id=${d.approval_id ?? 'unknown'}, decision_id=${d.decision_id})`,
      {
        status: 'pending_approval',
        verdict: d.verdict,
        decision_id: d.decision_id,
        ...(d.approval_id ? { approval_id: d.approval_id } : {}),
        decision: params.signedDecision,
      },
      false
    );
  }

  if (d.verdict === 'CHECK_PASS') {
    return textResult(
      `A2M guard check passed (decision_id=${d.decision_id}); external executor was not invoked`,
      {
        status: 'check_pass',
        verdict: d.verdict,
        decision_id: d.decision_id,
        decision: params.signedDecision,
      },
      false
    );
  }

  return textResult(
    `A2M guard ${d.verdict} and executed (client_order_id=${d.client_order_id ?? 'n/a'}, event_id=${params.ack?.event_id ?? 'n/a'})`,
    {
      status: 'executed',
      verdict: d.verdict,
      decision_id: d.decision_id,
      ...(d.client_order_id ? { client_order_id: d.client_order_id } : {}),
      ...(d.requested_qty ? { requested_qty: d.requested_qty } : {}),
      ...(d.qty ? { qty: d.qty } : {}),
      ...(params.report ? { report: params.report } : {}),
      ...(params.ack ? { ack: params.ack } : {}),
      decision: params.signedDecision,
    },
    false
  );
}

export function formatErrorResult(err: unknown, fallbackCode = 'A2M_ERROR'): McpToolResult {
  if (err instanceof A2MError) {
    return textResult(
      `A2M error (${err.code}): ${err.message}`,
      {
        error: {
          code: err.code,
          status: err.status,
          message: err.message,
        },
      },
      true
    );
  }
  const message = err instanceof Error ? err.message : String(err);
  return textResult(
    `A2M error (${fallbackCode}): ${message}`,
    {
      error: {
        code: fallbackCode,
        message,
      },
    },
    true
  );
}
