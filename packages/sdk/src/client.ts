import type {
  Decision,
  ExecutionReport,
  ExternalSnapshot,
  FillView,
  OrderIntent,
  OrderView,
  PublicKey,
  SignedDecision,
} from '@a2m-protocol/core';
import { A2MError, createRequest, hasSignedDecision, type ClientOptions } from './http.js';

export interface DecisionResult {
  decision: SignedDecision;
  shadow_hits?: unknown[] | null;
  error?: { code: string; message: string };
}

export interface PlaceResult extends DecisionResult {
  status?: 'unknown';
  client_order_id?: string;
  order?: OrderView;
}

export interface AuthorizationResult extends DecisionResult {
  status: 'approved' | 'pending_approval' | 'rejected';
}

export interface OrderDetail {
  order: OrderView;
  fills: FillView[];
  tca: Record<string, unknown>;
}

export interface DecisionLookup {
  decision: SignedDecision;
}

export interface ApprovalRecord {
  id: string;
  tenant_id: string;
  user_id?: string;
  agent_id: string;
  decision_id?: string;
  status: string;
  reason?: string;
  reviewed_by?: string;
  created_at: string;
  expires_at: string;
  [key: string]: unknown;
}

export interface ApprovalLookup {
  approval: ApprovalRecord;
  decision?: Decision;
  signature?: string;
}

export interface ExecutionReportAck {
  accepted: boolean;
  event_id: string;
}

export function createClient(options: ClientOptions) {
  const request = createRequest(options);

  return {
    check(intent: OrderIntent): Promise<DecisionResult> {
      return request<DecisionResult>('POST', '/v2/finn/check', intent, { expectDecision: true });
    },

    place(intent: OrderIntent): Promise<PlaceResult> {
      return request<PlaceResult>('POST', '/v2/orders', intent, { expectDecision: true });
    },

    getOrder(clientOrderId: string): Promise<OrderDetail> {
      return request<OrderDetail>('GET', `/v2/orders/${encodeURIComponent(clientOrderId)}`);
    },

    authorize(intent: OrderIntent, snapshot: ExternalSnapshot): Promise<AuthorizationResult> {
      return request<AuthorizationResult>(
        'POST',
        '/v2/finn/authorize',
        { intent, external_snapshot: snapshot },
        { expectDecision: true }
      );
    },

    async getDecision(decisionId: string): Promise<DecisionLookup> {
      const body = await request<unknown>(
        'GET',
        `/v2/finn/decisions/${encodeURIComponent(decisionId)}`
      );
      if (!hasSignedDecision(body)) {
        throw new A2MError({
          status: 200,
          code: 'A2M_INVALID_RESPONSE',
          message: 'GET /v2/finn/decisions/{id} response is missing a signed decision',
          body,
        });
      }
      return body as DecisionLookup;
    },

    getApproval(approvalId: string): Promise<ApprovalLookup> {
      return request<ApprovalLookup>('GET', `/v2/finn/approvals/${encodeURIComponent(approvalId)}`);
    },

    async reportExecution(event: ExecutionReport): Promise<ExecutionReportAck> {
      const body = await request<Partial<ExecutionReportAck>>(
        'POST',
        '/v2/finn/execution-reports',
        event
      );
      if (!body || body.accepted !== true || typeof body.event_id !== 'string' || !body.event_id) {
        throw new A2MError({
          status: 200,
          code: 'A2M_INVALID_RESPONSE',
          message: 'POST /v2/finn/execution-reports response missing accepted=true and event_id',
          body,
        });
      }
      return { accepted: true, event_id: body.event_id };
    },

    async keys(): Promise<PublicKey[]> {
      const body = await request<{ keys?: PublicKey[] }>('GET', '/v2/trust/keys', undefined, {
        auth: false,
      });
      if (!body || !Array.isArray(body.keys)) {
        throw new A2MError({
          status: 200,
          code: 'A2M_INVALID_RESPONSE',
          message: 'GET /v2/trust/keys response is missing keys array',
          body,
        });
      }
      return body.keys;
    },
  };
}

export type Client = ReturnType<typeof createClient>;
