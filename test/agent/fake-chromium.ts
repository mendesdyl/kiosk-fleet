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

/** How an address answers: a page, a 502 page, no connection, nothing to show (204), or not yet. */
export type Outcome = "ok" | 502 | "refused" | "nothing" | "pending";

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
  private readonly ids: number[] = [];
  private address = "about:blank";
  private showingError = false;
  private loads = 0;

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

  /** Answers a call that was left unanswered. */
  answer(call: Call, result: object): void {
    this.write({ id: this.ids[this.calls.indexOf(call)], result });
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
    this.ids.push(id);
    let message: object;
    try {
      const handler = this.chromium.handlers[call.method];
      const result = handler ? handler(rest) : this.defaults(rest);
      if (result === NEVER) return;
      message = { id, result };
    } catch (err) {
      message = { id, error: { message: (err as Error).message } };
    }
    this.write(message);
  }

  private write(message: object): void {
    if (!this.input.writableEnded) this.input.write(`${JSON.stringify(message)}\0`);
  }

  private load(address: string): object {
    const loaderId = `nav-${++this.loads}`;
    const [url = "", fragment] = address.split("#");
    const session = "session-kiosk";
    const emit = (method: string, params: object) => this.emit(method, params, session);
    const commit = (frame: object) =>
      emit("Page.frameNavigated", { frame: { id: "kiosk", loaderId, ...frame } });
    const respond = (status: number) =>
      emit("Network.responseReceived", {
        type: "Document",
        frameId: "kiosk",
        loaderId,
        response: { status, url },
      });
    const outcome = this.chromium.site[address] ?? "ok";
    emit("Network.requestWillBeSent", {
      type: "Document",
      frameId: "kiosk",
      loaderId,
      request: { url },
    });
    if (outcome === "pending") return { frameId: "kiosk", loaderId };
    if (outcome === "nothing") {
      respond(204);
      emit("Network.loadingFailed", { requestId: loaderId });
      return { frameId: "kiosk", loaderId, errorText: "net::ERR_ABORTED" };
    }
    this.address = address;
    this.showingError = outcome === "refused";
    if (outcome === "refused") {
      commit({ url: "chrome-error://chromewebdata/", unreachableUrl: address });
      return { frameId: "kiosk", loaderId, errorText: "net::ERR_CONNECTION_REFUSED" };
    }
    respond(outcome === "ok" ? 200 : outcome);
    commit({ url, urlFragment: fragment === undefined ? undefined : `#${fragment}` });
    return { frameId: "kiosk", loaderId };
  }

  private defaults({ method, params, sessionId }: Call): unknown {
    switch (method) {
      case "Page.navigate": {
        const base = (address: string) => address.split("#")[0];
        const sameDocument =
          !this.showingError && params.url.includes("#") && base(params.url) === base(this.address);
        if (!sameDocument) return this.load(params.url);
        this.address = params.url;
        this.emit("Page.navigatedWithinDocument", { url: params.url }, sessionId);
        return { frameId: "kiosk" };
      }
      case "Page.reload":
        this.load(this.address);
        return {};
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
  readonly site: Record<string, Outcome> = {};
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
