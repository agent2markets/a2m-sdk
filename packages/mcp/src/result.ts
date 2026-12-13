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

function toolResult(
  text: string,
  data: Record<string, unknown>,
  isError = false
): McpToolResult {
  return {
    content: [{ type: 'text', text }],
    structuredContent: data,
    ...(isError && { isError: true }),
  };
}

export function formatCheckResult(result: DecisionResult): McpToolResult {
  const d = result.decision.decision;
  const text =
    d.verdict === 'REJECT'
      ? `A2M check rejected (${d.code ?? 'A2M_REJECTED'}): ${d.message ?? 'order violates mandate'}`
      : `A2M check ${d.verdict} (decision_id=${d.decision_id})`;

  return toolResult(
    text,
    { verdict: d.verdict, decision: result.decision, shadow_hits: result.shadow_hits },
    d.verdict === 'REJECT'
  );
}

export function formatPlaceResult(result: PlaceResult): McpToolResult {
  const d = result.decision.decision;
  const orderId = result.order?.client_order_id ?? result.client_order_id ?? d.client_order_id;

  if (result.status === 'unknown') {
    return toolResult(
      `Order outcome unknown (client_order_id=${orderId ?? 'unknown'}). Query getOrder before retrying.`,
      { ...result, verdict: d.verdict, client_order_id: orderId }
    );
  }
  if (d.verdict === 'REJECT') {
    return toolResult(
      `A2M order rejected (${d.code ?? 'A2M_REJECTED'}): ${d.message ?? 'order violates mandate'}`,
      { ...result, verdict: d.verdict },
      true
    );
  }
  if (d.verdict === 'PENDING_APPROVAL') {
    return toolResult(
      `A2M order pending approval (approval_id=${d.approval_id ?? 'unknown'}, decision_id=${d.decision_id})`,
      { ...result, verdict: d.verdict }
    );
  }
  return toolResult(
    `Order ${result.order?.state ?? 'submitted'} (client_order_id=${orderId ?? 'n/a'})`,
    { ...result, verdict: d.verdict, client_order_id: orderId }
  );
}

export function formatGuardOutcome(params: {
  signedDecision: SignedDecision;
  report?: ExecutionReport;
  ack?: ExecutionReportAck;
  reportError?: unknown;
  executeError?: unknown;
}): McpToolResult {
  const { signedDecision, report, ack, reportError, executeError } = params;
  const d = signedDecision.decision;

  if (executeError !== undefined) {
    const message = executeError instanceof Error ? executeError.message : String(executeError);
    return toolResult(
      `External execution error (client_order_id=${d.client_order_id ?? 'unknown'}): ${message}. Reconcile with the venue before retrying.`,
      {
        verdict: d.verdict,
        client_order_id: d.client_order_id,
        error: { code: 'A2M_EXECUTION_ERROR', message },
        decision: signedDecision,
      },
      true
    );
  }

  if (reportError !== undefined && report) {
    const message = reportError instanceof Error ? reportError.message : String(reportError);
    return toolResult(
      `Venue returned state=${report.state ?? report.type} (client_order_id=${d.client_order_id ?? 'unknown'}), but reportExecution failed: ${message}. Replay reportExecution with event_id=${report.event_id} without re-executing.`,
      {
        verdict: d.verdict,
        order_state: report.state ?? report.type,
        client_order_id: d.client_order_id,
        report,
        error: { code: 'A2M_REPORT_FAILED', message },
        decision: signedDecision,
      },
      true
    );
  }

  if (!report) {
    const isRejected = d.verdict === 'REJECT';
    const text = isRejected
      ? `A2M guard rejected (${d.code ?? 'A2M_REJECTED'}): ${d.message ?? 'order violates mandate'}`
      : d.verdict === 'PENDING_APPROVAL'
        ? `A2M guard pending approval (approval_id=${d.approval_id ?? 'unknown'}, decision_id=${d.decision_id})`
        : `A2M guard ${d.verdict} (decision_id=${d.decision_id}); external executor not invoked`;
    return toolResult(
      text,
      { verdict: d.verdict, decision: signedDecision },
      isRejected
    );
  }

  const orderState = report.state ?? report.type;
  const venueRejected = report.state === 'rejected' || report.type === 'order_rejected';
  const text = venueRejected
    ? `Venue rejected order (client_order_id=${d.client_order_id ?? 'n/a'}): ${report.reason ?? 'rejected'}; report acknowledged (event_id=${ack?.event_id ?? report.event_id})`
    : `Order ${orderState} (client_order_id=${d.client_order_id ?? 'n/a'}, event_id=${ack?.event_id ?? report.event_id})`;

  return toolResult(
    text,
    {
      verdict: d.verdict,
      order_state: orderState,
      event_type: report.type,
      client_order_id: d.client_order_id,
      report,
      ack,
      decision: signedDecision,
    },
    venueRejected
  );
}

export function formatErrorResult(err: unknown, fallbackCode = 'A2M_ERROR'): McpToolResult {
  if (err instanceof A2MError) {
    return toolResult(
      `A2M error (${err.code}): ${err.message}`,
      { error: { code: err.code, status: err.status, message: err.message } },
      true
    );
  }
  const message = err instanceof Error ? err.message : String(err);
  return toolResult(
    `A2M error (${fallbackCode}): ${message}`,
    { error: { code: fallbackCode, message } },
    true
  );
}
