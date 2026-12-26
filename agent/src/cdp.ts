import type { Readable, Writable } from "node:stream";

export class CdpClosedError extends Error {
  constructor(message = "The browser connection is closed") {
    super(message);
    this.name = "CdpClosedError";
  }
}

interface CdpEvent {
  method: string;
  params: unknown;
  sessionId?: string;
}

interface Pending {
  resolve: (result: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

// The name only: a message or error text could carry page data.
const logIgnored = (err: unknown): void =>
  console.error("Ignored a browser message:", err instanceof Error ? err.name : "unknown");

/** DevTools protocol over Chromium's --remote-debugging-pipe: JSON messages ended by NUL. */
export class CdpClient {
  private readonly pending = new Map<number, Pending>();
  private readonly listeners: ((e: CdpEvent) => void)[] = [];
  private readonly timeoutMs: number;
  private chunks: Buffer[] = [];
  private nextId = 1;
  private closed = false;

  constructor(
    private readonly input: Readable,
    private readonly output: Writable,
    opts: { timeoutMs?: number } = {},
  ) {
    // Below the dashboard's 5000 ms, so it gets our error rather than its own timeout.
    this.timeoutMs = opts.timeoutMs ?? 3000;
    const fail = () => this.fail();
    input.on("data", (chunk: Buffer) => this.receive(chunk));
    // A dead Chromium does not always raise an error on either pipe, so watch every ending.
    input.on("end", fail).on("close", fail).on("error", fail);
    // Without an error listener an EPIPE would crash the agent.
    output.on("close", fail).on("error", fail);
  }

  send<T = unknown>(method: string, params?: object, sessionId?: string): Promise<T> {
    if (this.closed || !this.input.readable || !this.output.writable) {
      return Promise.reject(new CdpClosedError());
    }
    const id = this.nextId++;
    const message = `${JSON.stringify({ id, method, params, sessionId })}\0`;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out`));
      }, this.timeoutMs);
      this.pending.set(id, { resolve: resolve as (result: unknown) => void, reject, timer });
      this.output.write(message);
    });
  }

  on(listener: (e: CdpEvent) => void): void {
    this.listeners.push(listener);
  }

  close(): void {
    this.fail();
    this.output.end();
    this.input.destroy();
  }

  private fail(): void {
    this.closed = true;
    this.chunks = [];
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(new CdpClosedError());
    }
    this.pending.clear();
  }

  // Split on NUL before decoding, so a character cut across chunks stays whole.
  private receive(chunk: Buffer): void {
    let start = 0;
    for (let end = chunk.indexOf(0); end !== -1; end = chunk.indexOf(0, start)) {
      this.chunks.push(chunk.subarray(start, end));
      const message = Buffer.concat(this.chunks).toString("utf8");
      this.chunks = [];
      this.handle(message);
      start = end + 1;
    }
    if (start < chunk.length) this.chunks.push(chunk.subarray(start));
  }

  private handle(text: string): void {
    // A bad message or listener must not take the agent down with it.
    try {
      const { id, method, params, sessionId, result, error } = JSON.parse(text);
      if (typeof id === "number") {
        const call = this.pending.get(id);
        if (!call) return;
        this.pending.delete(id);
        clearTimeout(call.timer);
        if (error) call.reject(new Error(String(error.message)));
        else call.resolve(result);
      } else if (typeof method === "string") {
        const event = { method, params, ...(sessionId === undefined ? {} : { sessionId }) };
        for (const listener of this.listeners) {
          try {
            listener(event);
          } catch (err) {
            logIgnored(err);
          }
        }
      }
    } catch (err) {
      logIgnored(err);
    }
  }
}
