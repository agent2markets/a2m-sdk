export type Side = 'buy' | 'sell';

export type OrderType = 'limit' | 'market' | 'stop' | 'stop_limit' | 'trailing_stop';

export type TimeInForce = 'gtc' | 'ioc' | 'fok' | 'post_only' | 'day' | 'gtd' | 'opg' | 'cls';

export type SingleLegOrderClass = 'simple';

export type OrderClass = 'simple' | 'bracket' | 'oto' | 'oco' | 'mleg';

export type Environment = 'paper' | 'testnet' | 'live';

export type MarginMode = 'cash' | 'cross' | 'isolated';

export type AssetClass =
  | 'equity'
  | 'etf'
  | 'crypto'
  | 'option'
  | 'future'
  | 'fx'
  | 'warrant'
  | 'commodity'
  | 'prediction'
  | 'index';

export type ProductClass = 'spot' | 'perpetual' | 'future' | 'option' | 'binary';

export type TradingSession = 'continuous' | 'rth_only' | 'extended' | 'overnight';

export type EnforcementMode = 'custodial_fairx' | 'external_oms' | 'client_hook' | 'venue_verified';

export type Verdict = 'ACCEPT' | 'RESIZE' | 'REJECT' | 'CHECK_PASS' | 'PENDING_APPROVAL';

export type OrderState =
  | 'new'
  | 'pending_new'
  | 'acked'
  | 'partially_filled'
  | 'working'
  | 'pending_cancel'
  | 'pending_replace'
  | 'filled'
  | 'cancelled'
  | 'rejected'
  | 'expired'
  | 'replaced'
  | 'unknown';

export interface AccountKey {
  venue: string;
  environment: Environment;
  account_ref: string;
  subaccount_ref?: string;
}

export interface ExpirySpec {
  good_til_time?: string;
  good_til_block?: number;
}

export interface OrderIntent {
  intent_id: string;
  venue: string;
  instrument: string;
  side?: Side;
  qty?: string;
  notional?: string;
  order_type: OrderType;
  limit_price?: string;
  stop_price?: string;
  trail_price?: string;
  trail_percent?: string;
  time_in_force: TimeInForce;
  trading_session?: TradingSession;
  extended_hours?: boolean;
  order_class?: SingleLegOrderClass;
  position_intent?: string;
  replaces_order_id?: string;
  action?: string;
  reduce_only?: boolean;
  leverage?: string;
  margin_mode?: MarginMode;
  expiry?: ExpirySpec;
  venue_extensions?: Record<string, string>;
}

/**
 * Canonical A2M v2 Finn authorization payload signed with Ed25519 (`schema_version: 2`).
 * Preserves any additional fields returned by the server so offline verification never drops signed data.
 */
export interface Decision {
  schema_version: number;
  key_id: string;
  decision_id: string;
  intent_id: string;
  verdict: Verdict;
  enforcement: EnforcementMode;
  tenant_id: string;
  user_id: string;
  agent_id: string;
  mandate_id: string;
  mandate_version: number;
  account_id: string;
  account_key: AccountKey;
  client_order_id?: string;
  reservation_id?: string;
  approval_id?: string;
  instrument: string;
  instrument_canonical?: string;
  multiplier?: string;
  asset_class: AssetClass;
  product_class: ProductClass;
  currency: string;
  side?: Side;
  qty?: string;
  requested_qty?: string;
  notional?: string;
  order_type: OrderType;
  limit_price?: string;
  stop_price?: string;
  trail_price?: string;
  trail_percent?: string;
  time_in_force: TimeInForce;
  trading_session: TradingSession;
  order_class: OrderClass;
  position_intent?: string;
  replaces_order_id?: string;
  action?: string;
  reduce_only: boolean;
  leverage: string;
  leverage_requested?: boolean;
  margin_mode: MarginMode;
  reference_price: string;
  protect_price?: string;
  price_collar_bps: number;
  reserved_notional: string;
  expiry?: ExpirySpec;
  venue_extensions?: Record<string, string>;
  code?: string;
  message?: string;
  issued_at: string;
  expires_at: string;
  [key: string]: unknown;
}

export interface SignedDecision {
  decision: Decision;
  signature: string;
}

export interface PublicKey {
  key_id: string;
  algorithm: string;
  public_key: string;
}

export interface OrderView {
  client_order_id: string;
  venue_client_id?: string;
  venue_order_id?: string;
  decision_id: string;
  intent_id: string;
  tenant_id: string;
  user_id: string;
  agent_id: string;
  account_id: string;
  account_key: AccountKey;
  instrument: string;
  side: Side;
  qty: string;
  order_type: OrderType;
  limit_price?: string;
  time_in_force: TimeInForce;
  order_class: OrderClass;
  state: OrderState;
  native_status?: string;
  filled_qty: string;
  avg_px?: string;
  arrival_px: string;
  fees: string;
  fee_currency?: string;
  reservation_id?: string;
  reduce_only: boolean;
  submit_attempts: number;
  missing_reconcile_count: number;
  replaced_by?: string;
  last_error?: string;
  origin: string;
  finn_settled?: boolean;
  created_at: string;
  updated_at: string;
}

export interface FillView {
  fill_id: string;
  account_id?: string;
  client_order_id?: string;
  venue_order_id?: string;
  instrument: string;
  side: Side;
  qty: string;
  price: string;
  fee: string;
  fee_currency: string;
  external?: boolean;
  tx_hash?: string;
  executed_at: string;
}

export interface ExternalSnapshot {
  captured_at: string;
  account_ref?: string;
  environment?: Environment;
  reference_price?: string;
  bid_price?: string;
  ask_price?: string;
  equity_usd?: string;
  available_margin_usd?: string;
  open_orders_count?: number;
  orders_last_minute?: number;
  current_position_qty?: string;
  working_buy_qty?: string;
  working_sell_qty?: string;
  current_leverage?: string;
  position_notional_usd?: string;
  open_orders_notional_usd?: string;
}

export type ExecutionEventType =
  | 'heartbeat'
  | 'stream_connected'
  | 'stream_lost'
  | 'auth_expired'
  | 'order_acked'
  | 'order_partial_fill'
  | 'order_filled'
  | 'order_canceled'
  | 'order_rejected'
  | 'order_expired'
  | 'order_replaced'
  | 'cancel_rejected'
  | 'external_fill'
  | 'balance_update';

/**
 * Matches Go `contracts.ExecutionEvent` accepted by `POST /v2/finn/execution-reports`.
 */
export interface ExecutionReport {
  event_id: string;
  stream_seq?: number;
  account_key: AccountKey;
  type: ExecutionEventType;
  client_order_id?: string;
  venue_client_id?: string;
  venue_order_id?: string;
  replaced_by_order_id?: string;
  state?: OrderState;
  native_status?: string;
  reason?: string;
  cum_filled_qty?: string;
  leaves_qty?: string;
  fill?: FillView;
  venue_ts: string;
  received_at: string;
}
