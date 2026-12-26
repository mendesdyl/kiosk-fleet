import { BrowserDownError, type BrowserDriver } from "./browser.js";
import type { AgentCommand } from "./command.js";
import { coverHtml } from "./cover.js";

type Blackout = Extract<AgentCommand, { type: "blackout"; on: true }>;

interface Cover {
  html: string;
  expiresAt: number;
  timer: NodeJS.Timeout;
}

// The name only: a browser's error text can carry a page address.
const report = (what: string) => (err: unknown) =>
  console.error(`${what}: ${err instanceof Error ? err.name : "unknown error"}`);

/** Runs commands. Owns the blackout, which has to outlive any one Chromium process. */
export class Kiosk {
  private cover?: Cover;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly browser: BrowserDriver,
    private readonly startUrl: string,
  ) {
    browser.onUp(() => {
      this.inOrder(() => this.reapply()).catch(report("Blackout could not be reapplied"));
    });
  }

  get blackout(): { visible: boolean } {
    return { visible: this.cover !== undefined };
  }

  get browserUp(): boolean {
    return this.browser.up;
  }

  screenshot(): Promise<Buffer> {
    return this.browser.screenshot();
  }

  async run(command: AgentCommand): Promise<void> {
    switch (command.type) {
      case "refresh":
        return this.browser.reload();
      case "home":
        return this.browser.navigate(this.startUrl);
      case "loadUrl":
        return this.browser.navigate(command.url);
      case "backward":
        return this.browser.back();
      case "forward":
        return this.browser.forward();
      case "clearCache":
        return this.browser.clearCache();
      case "clearCookies":
        return this.browser.clearCookies();
      case "blackout": {
        if (!command.on) return this.inOrder(() => this.lift());
        // Counted from the request, not from when its turn comes.
        const expiresAt = Date.now() + command.expireSeconds * 1000;
        return this.inOrder(() => this.show(command, expiresAt));
      }
    }
  }

  // One blackout change at a time, so the last request decides what is left on screen.
  private inOrder(task: () => Promise<void>): Promise<void> {
    const result = this.queue.then(task);
    this.queue = result.catch(() => {});
    return result;
  }

  private async show(command: Blackout, expiresAt: number): Promise<void> {
    const html = coverHtml(command);
    await this.place(html);
    this.clear();
    const timer = setTimeout(() => this.expire(cover), Math.max(0, expiresAt - Date.now()));
    const cover: Cover = { html, expiresAt, timer };
    this.cover = cover;
  }

  // The driver leaves no cover behind a failure, so none is reported. A browser that is down has
  // failed at nothing: an active blackout stays, to return when it is back up.
  private async place(html: string): Promise<void> {
    try {
      await this.browser.showCover(html);
    } catch (err) {
      if (!(err instanceof BrowserDownError)) this.clear();
      throw err;
    }
  }

  // Forgotten before the browser is asked, so a failure cannot bring the cover back.
  private async lift(): Promise<void> {
    this.clear();
    await this.browser.hideCover();
  }

  private expire(cover: Cover): void {
    this.inOrder(async () => {
      // A later request may have replaced it while this one waited its turn.
      if (this.cover === cover) await this.lift();
    }).catch(report("Blackout did not lift"));
  }

  private async reapply(): Promise<void> {
    const cover = this.cover;
    if (!cover) return;
    // Its timer can be overdue, for example after a suspend.
    if (Date.now() >= cover.expiresAt) this.clear();
    else await this.place(cover.html);
  }

  private clear(): void {
    clearTimeout(this.cover?.timer);
    this.cover = undefined;
  }
}
