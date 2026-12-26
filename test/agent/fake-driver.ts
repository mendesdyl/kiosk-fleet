import { BrowserDownError, type BrowserDriver } from "../../agent/src/browser.js";

/** A browser that records what it was asked and can be taken down, restarted or made to fail. */
export class FakeDriver implements BrowserDriver {
  up = true;
  readonly calls: string[] = [];
  /** The HTML of the cover on screen, if any. */
  cover: string | undefined;
  image = Buffer.from("jpeg");
  /** Errors to throw from the named method, until deleted. */
  readonly failures: Partial<Record<keyof BrowserDriver, Error>> = {};
  private readonly listeners: (() => void)[] = [];
  private held?: Promise<void>;

  start(): void {}
  async stop(): Promise<void> {}

  onUp(cb: () => void): void {
    this.listeners.push(cb);
  }

  /** Chromium exits, taking the cover with it. */
  crash(): void {
    this.up = false;
    this.cover = undefined;
  }

  restart(): void {
    this.up = true;
    for (const cb of this.listeners) cb();
  }

  /** Makes the next call wait until the returned function is called. */
  hold(): () => void {
    let release = () => {};
    this.held = new Promise<void>((resolve) => {
      release = resolve;
    });
    return release;
  }

  navigate = (url: string) => this.act("navigate", url);
  reload = () => this.act("reload");
  back = () => this.act("back");
  forward = () => this.act("forward");
  clearCache = () => this.act("clearCache");
  clearCookies = () => this.act("clearCookies");

  async showCover(html: string): Promise<void> {
    try {
      await this.act("showCover");
    } catch (err) {
      // As the real driver does: a failed cover leaves none behind.
      this.cover = undefined;
      throw err;
    }
    this.cover = html;
  }

  async hideCover(): Promise<void> {
    try {
      await this.act("hideCover");
    } finally {
      // The real driver only fails a hide by giving up the browser, which takes the cover too.
      this.cover = undefined;
    }
  }

  async screenshot(): Promise<Buffer> {
    await this.act("screenshot");
    return this.image;
  }

  private async act(method: keyof BrowserDriver, detail?: string): Promise<void> {
    if (!this.up) throw new BrowserDownError();
    this.calls.push(detail === undefined ? method : `${method} ${detail}`);
    const held = this.held;
    this.held = undefined;
    await held;
    const failure = this.failures[method];
    if (failure) throw failure;
  }
}
