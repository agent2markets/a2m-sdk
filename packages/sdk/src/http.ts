import type { SignedDecision } from '@a2m-protocol/core';

export type TokenProvider = string | (() => string | Promise<string>);

export interface ClientOptions {
  baseUrl: string;
  token: TokenProvider;
  fetch?: typeof globalThis.fetch;
}

export interface RequestOptions {
  auth?: boolean;
  parseResponse?: (response: Response, body: unknown) => unknown;
}

export type RequestFn = <T>(
  method: string,
  path: string,
  body?: unknown,
  options?: RequestOptions
) => Promise<T>;

export class A2MError extends Error {
  readonly status: number;
  readonly code: string;
  readonly body: unknown;

  constructor(params: {
    status: number;
    code: string;
    message: string;
    body?: unknown;
    cause?: unknown;
  }) {
    super(params.message, params.cause !== undefined ? { cause: params.cause } : undefined);
    this.name = 'A2MError';
    this.status = params.status;
    this.code = params.code;
    this.body = params.body;
  }

  static fromResponse(status: number, body: unknown): A2MError {
    if (body && typeof body === 'object') {
      const rec = body as Record<string, unknown>;
      const errObj =
        rec.error && typeof rec.error === 'object' ? (rec.error as Record<string, unknown>) : undefined;
      const code =
        (typeof errObj?.code === 'string' && errObj.code) ||
        (typeof rec.code === 'string' && rec.code) ||
        `HTTP_${status}`;
      const message =
        (typeof errObj?.message === 'string' && errObj.message) ||
        (typeof rec.message === 'string' && rec.message) ||
        `A2M request failed with HTTP ${status}`;
      return new A2MError({ status, code, message, body });
    }
    return new A2MError({
      status,
      code: `HTTP_${status}`,
      message: typeof body === 'string' && body.trim() ? body.trim() : `A2M request failed with HTTP ${status}`,
      body,
    });
  }
}

export function hasSignedDecision(body: unknown): body is { decision: SignedDecision } {
  if (!body || typeof body !== 'object') return false;
  const outer = (body as Record<string, unknown>).decision;
  if (!outer || typeof outer !== 'object') return false;
  const rec = outer as Record<string, unknown>;
  if (typeof rec.signature !== 'string' || rec.signature.length === 0) return false;
  if (!rec.decision || typeof rec.decision !== 'object') return false;
  const inner = rec.decision as Record<string, unknown>;
  return typeof inner.verdict === 'string' && typeof inner.decision_id === 'string';
}

export function readDecisionResult(response: Response, body: unknown): unknown {
  const status = response.status;
  if ((status === 200 || status === 202 || status === 422) && hasSignedDecision(body)) {
    return body;
  }
  throw A2MError.fromResponse(status, body);
}

function readJsonResult(response: Response, body: unknown): unknown {
  if (response.ok) return body;
  throw A2MError.fromResponse(response.status, body);
}

async function readBodyOnce(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export function createRequest(options: ClientOptions): RequestFn {
  const baseUrl = options.baseUrl?.trim().replace(/\/+$/, '');
  if (!baseUrl) {
    throw new Error('baseUrl is required');
  }
  const fetchImpl = options.fetch ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new Error('fetch implementation is unavailable in this runtime');
  }

  return async function request<T>(
    method: string,
    path: string,
    body?: unknown,
    reqOptions?: RequestOptions
  ): Promise<T> {
    if (!path.startsWith('/')) {
      throw new Error(`Relative service path must start with "/": received "${path}"`);
    }

    const headers: Record<string, string> = {
      accept: 'application/json',
    };

    if (reqOptions?.auth !== false) {
      const resolvedToken =
        typeof options.token === 'function' ? await options.token() : options.token;
      if (!resolvedToken || !resolvedToken.trim()) {
        throw new A2MError({
          status: 0,
          code: 'A2M_MISSING_TOKEN',
          message: 'Agent bearer token is required',
        });
      }
      headers.authorization = `Bearer ${resolvedToken.trim()}`;
    }

    const init: RequestInit = { method, headers };
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }

    let response: Response;
    try {
      response = await fetchImpl(`${baseUrl}${path}`, init);
    } catch (err) {
      throw new A2MError({
        status: 0,
        code: 'A2M_NETWORK_ERROR',
        message: err instanceof Error ? err.message : 'Network error calling A2M service',
        cause: err,
      });
    }

    const parsedBody = await readBodyOnce(response);
    const parser = reqOptions?.parseResponse ?? readJsonResult;
    return parser(response, parsedBody) as T;
  };
}
