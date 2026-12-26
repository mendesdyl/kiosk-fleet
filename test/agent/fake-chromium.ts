import { PassThrough } from "node:stream";
import type { BrowserProcess } from "../../agent/src/browser.js";

export interface Call {
  method: string;
  // biome-ignore lint/suspicious/noExplicitAny: tests read whatever the driver sent
  params: any;
  sessionId?: string;
}

/** Returns the result for a call; throwing sends a DevTools error. `NEVER` sends nothing. */
type Handler = (call: Call) => unknown;
export const NEVER = Symbol("never reply");

export interface HistoryState {
  currentIndex: number;
  entries: { id: number; url: string }[];
}

export class FakeProcess implements BrowserProcess {
  readonly input = new PassThrough();
  readonly output = new PassThrough();
  readonly calls: Call[] = [];
  killed = false;
  exited = false;
  /** Set to false for a process that ignores kill(). */
  diesWhenKilled = true;
  private exitListener?: () => void;
  private tabs = 0;
  private buffer = "";

  constructor(private readonly chromium: FakeChromium) {
    this.output.on("data", (chunk: Buffer) => {
      this.buffer += chunk.toString();
      const parts = this.buffer.split("\0");
      this.buffer = parts.pop() ?? "";
      for (const part of parts) this.receive(JSON.parse(part));
    });
  }

  onExit(cb: () => void): void {
    this.exitListener = cb;
  }

  kill(): void {
    this.killed = true;
    if (this.diesWhenKilled) queueMicrotask(() => this.exit());
  }

  exit(): void {
    if (this.exited) return;
    this.exited = true;
    this.input.end();
    this.exitListener?.();
  }

  emit(method: string, params: object, sessionId?: string): void {
    this.input.write(`${JSON.stringify({ method, params, sessionId })}\0`);
  }

  methods(): string[] {
    return this.calls.map((c) => c.method);
  }

  sent(method: string): Call[] {
    return this.calls.filter((c) => c.method === method);
  }

  private receive(call: Call & { id: number }): void {
    const { id, ...rest } = call;
    this.calls.push(rest);
    let message: object;
    try {
      const handler = this.chromium.handlers[call.method];
      const result = handler ? handler(rest) : this.defaults(rest);
      if (result === NEVER) return;
      message = { id, result };
    } catch (err) {
      message = { id, error: { message: (err as Error).message } };
    }
    if (!this.input.writableEnded) this.input.write(`${JSON.stringify(message)}\0`);
  }

  private defaults({ method, params, sessionId }: Call): unknown {
    switch (method) {
      case "Target.getTargets":
        return {
          targetInfos: [
            { targetId: "omnibox", type: "browser_ui", url: "chrome://omnibox" },
            { targetId: "kiosk", type: "page", url: "about:blank" },
          ],
        };
      case "Target.attachToTarget":
        return { sessionId: `session-${params.targetId}` };
      case "Target.createTarget":
        return { targetId: `tab-${++this.tabs}` };
      case "Page.getFrameTree":
        return { frameTree: { frame: { id: sessionId?.replace("session-", "") } } };
      case "Page.getNavigationHistory":
        return this.chromium.history;
      case "Page.captureScreenshot":
        return { data: Buffer.from(`jpeg of ${sessionId}`).toString("base64") };
      default:
        return {};
    }
  }
}

/** Stands in for Chromium: speaks the pipe protocol from memory and records every call. */
export class FakeChromium {
  readonly processes: FakeProcess[] = [];
  readonly handlers: Record<string, Handler> = {};
  history: HistoryState = { currentIndex: 0, entries: [{ id: 1, url: "about:blank" }] };

  readonly launch = (): FakeProcess => {
    const process = new FakeProcess(this);
    this.processes.push(process);
    return process;
  };

  /** The newest process. */
  get current(): FakeProcess {
    const process = this.processes.at(-1);
    if (!process) throw new Error("Chromium was not launched");
    return process;
  }
}
