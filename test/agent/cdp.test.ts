import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CdpClient, CdpClosedError } from "../../agent/src/cdp.js";

function setup(opts?: { timeoutMs?: number }) {
  const input = new PassThrough();
  const output = new PassThrough();
  const sent: { id: number; method: string; params?: unknown; sessionId?: string }[] = [];
  output.on("data", (chunk: Buffer) => {
    for (const part of chunk.toString().split("\0")) if (part) sent.push(JSON.parse(part));
  });
  const client = new CdpClient(input, output, opts);
  const reply = (message: object) => input.write(`${JSON.stringify(message)}\0`);
  return { input, output, client, sent, reply };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("CdpClient", () => {
  it("writes NUL-terminated messages", async () => {
    const { client, sent } = setup();
    client.send("Page.reload", { ignoreCache: true }, "s1").catch(() => {});
    await tick();
    expect(sent).toEqual([
      { id: 1, method: "Page.reload", params: { ignoreCache: true }, sessionId: "s1" },
    ]);
    client.close();
  });

  it("matches replies that arrive out of order", async () => {
    const { client, reply } = setup();
    const first = client.send("A.first");
    const second = client.send("A.second");
    reply({ id: 2, result: "two" });
    reply({ id: 1, result: "one" });
    await expect(first).resolves.toBe("one");
    await expect(second).resolves.toBe("two");
  });

  it("joins a message split inside a multi-byte character", async () => {
    const { client, input } = setup();
    const result = client.send("A.text");
    const bytes = Buffer.from(`${JSON.stringify({ id: 1, result: "café ☕" })}\0`);
    const cut = bytes.indexOf(Buffer.from("☕")) + 1;
    input.write(bytes.subarray(0, cut));
    await tick();
    input.write(bytes.subarray(cut));
    await expect(result).resolves.toBe("café ☕");
  });

  it("handles two messages in one chunk, including events", async () => {
    const { client, input } = setup();
    const events: unknown[] = [];
    client.on((e) => events.push(e));
    input.write(
      `{"method":"Page.loadEventFired","params":{}}\0{"method":"X.y","params":1,"sessionId":"s"}\0`,
    );
    await tick();
    expect(events).toEqual([
      { method: "Page.loadEventFired", params: {} },
      { method: "X.y", params: 1, sessionId: "s" },
    ]);
  });

  it("still tells the other listeners when one throws", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { client, input } = setup();
    const heard: string[] = [];
    client.on(() => {
      throw new Error("listener bug");
    });
    client.on((e) => heard.push(e.method));
    input.write('{"method":"A.event"}\0');
    await tick();
    expect(heard).toEqual(["A.event"]);
  });

  it("rejects with the message of a DevTools error", async () => {
    const { client, reply } = setup();
    const result = client.send("Page.navigate");
    reply({ id: 1, error: { code: -32000, message: "Cannot navigate" } });
    await expect(result).rejects.toThrow("Cannot navigate");
  });

  it("rejects after three seconds by default", async () => {
    vi.useFakeTimers();
    const { client } = setup();
    let failure: unknown;
    client.send("A.slow").catch((err) => {
      failure = err;
    });
    await vi.advanceTimersByTimeAsync(2999);
    expect(failure).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(String(failure)).toContain("A.slow timed out");
  });

  it("uses the given timeout", async () => {
    const { client } = setup({ timeoutMs: 10 });
    await expect(client.send("A.slow")).rejects.toThrow("timed out");
  });

  it("survives messages it cannot use", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const { client, input, reply } = setup();
    client.on(() => {
      throw new Error("listener bug");
    });
    const result = client.send("A.ok");
    input.write('not json\0null\0"text"\0{"id":99}\0{"method":"A.event"}\0');
    reply({ id: 1, result: true });
    await expect(result).resolves.toBe(true);
    // Bad JSON, null and the throwing listener.
    expect(logged).toHaveBeenCalledTimes(3);
  });

  const endings: [string, (s: ReturnType<typeof setup>) => void][] = [
    ["the input ends", (s) => s.input.end()],
    ["the input closes", (s) => s.input.destroy()],
    ["the input errors", (s) => s.input.destroy(new Error("ECONNRESET"))],
    ["writing fails", (s) => s.output.destroy(new Error("EPIPE"))],
    ["the client is closed", (s) => s.client.close()],
  ];

  it.each(endings)("rejects waiting and later calls when %s", async (_, end) => {
    const s = setup();
    const waiting = [s.client.send("A.one"), s.client.send("A.two")].map((p) =>
      expect(p).rejects.toBeInstanceOf(CdpClosedError),
    );
    end(s);
    await Promise.all(waiting);
    await expect(s.client.send("A.later")).rejects.toBeInstanceOf(CdpClosedError);
  });

  it("rejects calls on a pipe that was destroyed before the client existed", async () => {
    const input = new PassThrough();
    input.destroy();
    const client = new CdpClient(input, new PassThrough());
    await expect(client.send("A.one")).rejects.toBeInstanceOf(CdpClosedError);
  });

  it("does not crash on a late EPIPE", () => {
    const { client, output } = setup();
    client.close();
    expect(() => output.emit("error", new Error("EPIPE"))).not.toThrow();
  });
});
