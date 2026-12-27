// The core sees one event after another, never two at once. What an order leads to comes back as an event of its own.
import { AsyncLocalStorage } from 'node:async_hooks';

/** Outside of every script: what runs in here is not called off when the script stops that happened to cause it. */
const outside = AsyncLocalStorage.snapshot();

export class Queue {
  readonly #line: (() => void)[] = [];
  #busy = false;
  readonly #failed: (error: unknown) => void;

  constructor(failed: (error: unknown) => void) {
    this.#failed = failed;
  }

  add(turn: () => void): void {
    this.#line.push(turn);
    if (this.#busy) return;
    this.#busy = true;
    outside(() => {
      for (let next = this.#line.shift(); next; next = this.#line.shift())
        try {
          next();
        } catch (error) {
          this.#failed(error);
        }
    });
    this.#busy = false;
  }
}

/** A timer that no clock can fool: a computer sleeps and wakes, and then as much time has passed as its clock says. */
const LONGEST = 10_000;

export class Alarm {
  readonly #ring: () => void;
  #timer: NodeJS.Timeout | undefined;

  constructor(ring: () => void) {
    this.#ring = ring;
  }

  set(at: number): void {
    clearTimeout(this.#timer);
    const left = at - Date.now();
    // Node's timers can be a millisecond early. Then nothing would be due yet, and nobody would set this again.
    if (left <= 0) this.#timer = setTimeout(this.#ring, 0);
    else this.#timer = setTimeout(() => this.set(at), Math.min(left, LONGEST));
  }
}

export class Core<State, Event, Order> {
  readonly #queue: Queue;
  readonly #step: (state: State, event: Event, now: number) => readonly [State, readonly Order[]];
  readonly #carryOut: (order: Order) => void;
  #state: State;

  constructor(
    queue: Queue,
    state: State,
    step: (state: State, event: Event, now: number) => readonly [State, readonly Order[]],
    carryOut: (order: Order) => void,
  ) {
    this.#queue = queue;
    this.#state = state;
    this.#step = step;
    this.#carryOut = carryOut;
  }

  get state(): State {
    return this.#state;
  }

  send(event: Event): void {
    this.#queue.add(() => {
      const [state, orders] = this.#step(this.#state, event, Date.now());
      this.#state = state;
      this.carryOut(orders);
    });
  }

  carryOut(orders: readonly Order[]): void {
    for (const order of orders) this.#carryOut(order);
  }
}
