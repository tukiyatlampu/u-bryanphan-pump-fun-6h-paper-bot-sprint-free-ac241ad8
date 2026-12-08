// Entrypoint for the pump.fun 6H paper bot (agent-fun/replay/v2).
//
// The grader runs `node /bot/main.ts` with this directory mounted at /bot.
// The harness speaks newline-delimited JSON on stdin/stdout: one `hello`,
// then one `batch` per slot that carries universe events (each answered
// with exactly one `reply` echoing the batch seq), then `done`. This file
// owns the wire and keeps the replay state the strategy reads — account,
// positions, every curve's latest reserves, orders still in flight — and
// hands each batch to strategy.ts. It is a from-scratch implementation of
// the protocol as documented in the competition kit (protocol.schema.json
// and the SDK shim's type comments); no code is copied from the kit.
//
// Determinism: nothing here reads the clock, the environment, or a random
// source. Client ids are a plain counter. Map iteration is insertion
// order, fed only by the batch stream. The two graded executions of the
// same window therefore emit byte-identical replies.
//
// stdout carries replies only; diagnostics would go to stderr.

import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';
import type {
  BatchLike,
  CurveLike,
  HoldingLike,
  OrderOut,
  PendingLike,
  StateLike,
} from './strategy.ts';

interface HelloMessage {
  type: 'hello';
  seed: string;
  capital: { lamports: string };
  caps: {
    max_open_positions: number;
    max_order_bps_of_real_reserve: number;
    max_orders_per_batch: number;
  };
  latency_slots: number;
  fees: {
    base_fee_lamports: string;
    priority_fee_lamports: string;
    failed_tx_bps: number;
  };
}

interface WireOrder {
  side: 'buy' | 'sell';
  client_id: string;
  mint: string;
  quote_lamports?: string;
  token_amount?: string;
  max_slippage_bps: number;
}

class ReplayState implements StateLike {
  slot = -1;
  cash: bigint;
  readonly curves = new Map<string, CurveLike>();
  readonly positions = new Map<string, HoldingLike>();
  readonly pending = new Map<string, PendingLike & { order: WireOrder }>();
  readonly hello: HelloMessage;
  #nextId = 1;

  constructor(hello: HelloMessage) {
    this.hello = hello;
    this.cash = BigInt(hello.capital.lamports);
  }

  txFeeLamports(): bigint {
    return BigInt(this.hello.fees.base_fee_lamports) + BigInt(this.hello.fees.priority_fee_lamports);
  }

  maxBuyLamports(mint: string): bigint {
    const curve = this.curves.get(mint);
    if (curve === undefined || curve.complete) return 0n;
    return (curve.real_quote_reserves * BigInt(this.hello.caps.max_order_bps_of_real_reserve)) / 10_000n;
  }

  freeCashLamports(): bigint {
    const tx = this.txFeeLamports();
    let free = this.cash;
    for (const p of this.pending.values()) {
      free -= tx;
      if (p.order.side === 'buy') free -= BigInt(p.order.quote_lamports ?? '0');
    }
    return free;
  }

  committedPositionCount(): number {
    const mints = new Set<string>(this.positions.keys());
    for (const p of this.pending.values()) {
      if (p.order.side === 'buy') mints.add(p.order.mint);
    }
    return mints.size;
  }

  #curve(mint: string, createdSlot: number | null, slot: number): CurveLike {
    let curve = this.curves.get(mint);
    if (curve === undefined) {
      curve = {
        created_slot: createdSlot,
        virtual_token_reserves: 0n,
        virtual_quote_reserves: 0n,
        real_token_reserves: 0n,
        real_quote_reserves: 0n,
        reserves_slot: slot,
        trades: 0,
        complete: false,
      };
      this.curves.set(mint, curve);
    }
    return curve;
  }

  #setAccount(account: {
    cash_lamports: string;
    positions: { mint: string; token_amount: string; cost_lamports: string }[];
  }): void {
    this.cash = BigInt(account.cash_lamports);
    this.positions.clear();
    for (const p of account.positions) {
      const tokens = BigInt(p.token_amount);
      if (tokens > 0n) {
        this.positions.set(p.mint, {
          token_amount: tokens,
          cost_lamports: BigInt(p.cost_lamports),
        });
      }
    }
  }

  applyBatch(batch: any): void {
    this.slot = batch.slot;
    for (const fill of batch.fills ?? []) this.pending.delete(fill.client_id);
    this.#setAccount(batch.account);
    for (const mark of batch.marks ?? []) {
      const existing = this.curves.get(mark.mint);
      if (existing !== undefined && mark.slot < existing.reserves_slot) continue;
      const curve = this.#curve(mark.mint, null, mark.slot);
      curve.virtual_token_reserves = BigInt(mark.virtual_token_reserves);
      curve.virtual_quote_reserves = BigInt(mark.virtual_quote_reserves);
      curve.real_token_reserves = BigInt(mark.real_token_reserves);
      curve.real_quote_reserves = BigInt(mark.real_quote_reserves);
      curve.reserves_slot = mark.slot;
    }
    for (const event of batch.events ?? []) {
      if (event.event === 'CreateEvent') {
        const curve = this.#curve(event.mint, event.slot, event.slot);
        curve.created_slot = event.slot;
        curve.virtual_token_reserves = BigInt(event.virtual_token_reserves);
        curve.virtual_quote_reserves = BigInt(event.virtual_quote_reserves);
        curve.real_token_reserves = BigInt(event.real_token_reserves);
        curve.real_quote_reserves = 0n;
        curve.reserves_slot = event.slot;
      } else if (event.event === 'TradeEvent') {
        const curve = this.#curve(event.mint, null, event.slot);
        curve.virtual_token_reserves = BigInt(event.virtual_token_reserves);
        curve.virtual_quote_reserves = BigInt(event.virtual_quote_reserves);
        curve.real_token_reserves = BigInt(event.real_token_reserves);
        curve.real_quote_reserves = BigInt(event.real_quote_reserves);
        curve.reserves_slot = event.slot;
        curve.trades += 1;
      } else if (event.event === 'CompleteEvent') {
        const curve = this.#curve(event.mint, null, event.slot);
        curve.complete = true;
      }
    }
  }

  applyDone(done: any): void {
    this.#setAccount(done.account);
  }

  // Validate and record the strategy's orders, assigning client ids.
  // Anything malformed is dropped rather than sent: a protocol violation
  // fails the whole run, a dropped order only costs one decision.
  toWire(orders: OrderOut[]): WireOrder[] {
    const wire: WireOrder[] = [];
    const cap = this.hello.caps.max_orders_per_batch;
    for (const order of orders) {
      if (wire.length >= cap) break;
      if (typeof order.mint !== 'string' || order.mint.length < 32 || order.mint.length > 44) continue;
      const bps = Math.trunc(order.max_slippage_bps);
      if (!Number.isFinite(bps) || bps < 0 || bps > 10_000) continue;
      const clientId = `o${this.#nextId++}`;
      if (order.side === 'buy') {
        if (order.quote_lamports <= 0n) continue;
        const w: WireOrder = {
          side: 'buy',
          client_id: clientId,
          mint: order.mint,
          quote_lamports: order.quote_lamports.toString(),
          max_slippage_bps: bps,
        };
        wire.push(w);
        this.pending.set(clientId, { order: w });
      } else {
        if (order.token_amount <= 0n) continue;
        const w: WireOrder = {
          side: 'sell',
          client_id: clientId,
          mint: order.mint,
          token_amount: order.token_amount.toString(),
          max_slippage_bps: bps,
        };
        wire.push(w);
        this.pending.set(clientId, { order: w });
      }
    }
    return wire;
  }
}

async function* readLines(): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of process.stdin) {
    buffer += decoder.decode(chunk as Uint8Array, { stream: true });
    let index = buffer.indexOf('\n');
    while (index >= 0) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      if (line.length > 0) yield line;
      index = buffer.indexOf('\n');
    }
  }
  buffer += decoder.decode();
  if (buffer.trim().length > 0) yield buffer;
}

const strategy = createStrategy(DEFAULT_PARAMS);
let state: ReplayState | null = null;

for await (const line of readLines()) {
  const message = JSON.parse(line);
  if (message.type === 'hello') {
    state = new ReplayState(message as HelloMessage);
  } else if (message.type === 'batch') {
    if (state === null) throw new Error('batch before hello');
    state.applyBatch(message);
    const batch: BatchLike = {
      slot: message.slot,
      events: message.events ?? [],
      fills: message.fills ?? [],
    };
    let orders: OrderOut[] = [];
    try {
      orders = strategy.onBatch(state, batch);
    } catch (error) {
      // A strategy fault on one batch must not kill the run: reply empty
      // for this slot and keep answering. The fault is deterministic, so
      // both graded executions skip the same batch identically.
      console.error(`onBatch fault at seq ${message.seq}: ${String(error)}`);
      orders = [];
    }
    const reply = { type: 'reply', seq: message.seq, orders: state.toWire(orders) };
    process.stdout.write(`${JSON.stringify(reply)}\n`);
  } else if (message.type === 'done') {
    if (state !== null) state.applyDone(message);
    break;
  }
}
