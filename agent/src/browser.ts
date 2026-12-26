import { spawn } from "node:child_process";
import { unlinkSync } from "node:fs";
import { join } from "node:path";
import { PassThrough, type Readable, type Writable } from "node:stream";
import { CdpClient, CdpClosedError } from "./cdp.js";
import { type AgentConfig, isWebUrl } from "./config.js";

export class BrowserDownError extends Error {
  constructor() {
    super("The browser is not running");
    this.name = "BrowserDownError";
  }
}

export interface BrowserDriver {
  readonly up: boolean;
  start(): void;
  stop(): Promise<void>;
  onUp(cb: () => void): void; // each time Chromium is ready, including restarts
  navigate(url: string): Promise<void>;
  reload(): Promise<void>;
  back(): Promise<void>;
  forward(): Promise<void>;
  showCover(html: string): Promise<void>;
  hideCover(): Promise<void>;
  clearCache(): Promise<void>;
  clearCookies(): Promise<void>;
  screenshot(): Promise<Buffer>;
}

export interface BrowserProcess {
  input: Readable;
  output: Writable;
  onExit(cb: () => void): void;
  kill(): void;
}

export type LaunchBrowser = () => BrowserProcess;

export function launchChromium(
  cfg: Pick<AgentConfig, "chromiumPath" | "profileDir">,
): LaunchBrowser {
  return () => {
    // A lock left by a killed browser, or one from before a hostname change, blocks the start.
    try {
      unlinkSync(join(cfg.profileDir, "SingletonLock"));
    } catch {
      // Usually there is none.
    }
    // about:blank, so the start page is loaded over the pipe once its failures can be seen.
    const child = spawn(
      cfg.chromiumPath,
      [
        "--remote-debugging-pipe",
        `--user-data-dir=${cfg.profileDir}`,
        "--kiosk",
        "--no-first-run",
        "--ozone-platform=wayland",
        "--noerrdialogs",
        "--hide-crash-restore-bubble",
        "--disable-session-crashed-bubble",
        "--password-store=basic",
        // A sideways swipe would go back, first of all to the empty page Chromium starts on.
        "--overscroll-history-navigation=0",
        "about:blank",
      ],
      // Chromium reads commands on fd 3 and writes on fd 4. Its stderr can contain addresses.
      { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] },
    );
    let exited = false;
    let force: NodeJS.Timeout | undefined;
    let listener = () => {};
    const exit = () => {
      if (exited) return;
      exited = true;
      clearTimeout(force);
      listener();
    };
    child.on("exit", exit);
    // A missing binary raises only "error". With a pid, the process is still running.
    child.on("error", () => {
      if (child.pid === undefined) exit();
    });
    return {
      // Node leaves the pipes out when the spawn itself fails.
      input: (child.stdio?.[4] as Readable | undefined) ?? new PassThrough(),
      output: (child.stdio?.[3] as Writable | undefined) ?? new PassThrough(),
      onExit: (cb) => {
        listener = cb;
      },
      kill: () => {
        if (exited || force) return;
        // SIGTERM lets Chromium save cookies; a hung one needs SIGKILL.
        child.kill("SIGTERM");
        force = setTimeout(() => child.kill("SIGKILL"), 2000);
      },
    };
  };
}

const NAVIGATION_WAIT_MS = 250;
const RETRY_MS = 30_000;
// A retry leaves a page still waiting for its server alone, but not for ever.
const PENDING_MS = 5 * 60_000;
const CLOSE_ATTEMPTS = 3;
// The page usually announces a new tab's address. A tab opened by a frame inside it does not, and
// its address stays empty until its server answers. One that reports another kind never will.
const POPUP_PENDING_MS = 30_000;
const POPUP_EMPTY_MS = 10_000;
// An announcement and its tab arrive together; one left over must not claim a later tab.
const OPEN_MATCH_MS = 5000;
const CHECK_MS = 30_000;
const CHECK_FAILURES = 3;
// Nobody sees the picture taken for a check.
const CHECK_QUALITY = 1;
const CRASH_LOOP_MS = 30_000;
const HEALTHY_MS = 60_000;
const STOP_MS = 5000;
const PAGE_ATTEMPTS = 10;
const PAGE_WAIT_MS = 250;
const RESTART_SECONDS = [1, 2, 4, 8, 16, 30];

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const reason = (err: unknown) => (err instanceof Error ? err.message : "unknown error");

interface TargetInfo {
  targetId: string;
  type: string;
  url: string;
  openerId?: string;
}

interface Frame {
  id: string;
  parentId?: string;
  loaderId: string;
  url: string;
  urlFragment?: string;
  unreachableUrl?: string;
}

// The fields used from the events listened to.
interface EventParams {
  url: string;
  userGesture: boolean;
  requestId: string;
  request: { url: string };
  targetInfo: TargetInfo;
  targetId: string;
  sessionId: string;
  frame: Frame;
  frameId: string;
  loaderId: string;
  type: string;
  response: { status: number; url: string };
}

interface Popup {
  timer: NodeJS.Timeout;
  loaded: boolean;
  blank: boolean;
  /** Opened by the kiosk page, so its announcement is expected. */
  fromPage: boolean;
  announced: boolean;
}

/** Everything belonging to one Chromium process, so nothing carries over to the next. */
interface Run {
  proc: BrowserProcess;
  cdp: CdpClient;
  gone: Promise<void>;
  markGone: () => void;
  /** Set once the process is given up on; it may not have exited yet. */
  dead: boolean;
  upAt?: number;
  target: string;
  session?: string;
  cover?: { targetId: string; session: string };
  coverQueue: Promise<unknown>;
  popups: Map<string, Popup>;
  /** Announced tabs that have not appeared yet; no address means one not to load. */
  opens: { url?: string; at: number }[];
  health?: NodeJS.Timeout;
  crashedAt?: number;
  /** The address to retry until some page loads. */
  wanted?: string;
  retry?: NodeJS.Timeout;
  crashRetry?: NodeJS.Timeout;
  /** The newest document asked for; failures of earlier ones are out of date. */
  loader?: string;
  pendingSince?: number;
  failedLoader?: string;
  /** Counts navigation commands, to tell whether a late reply is still the newest. */
  commands: number;
  dialogOpen: boolean;
}

export class ChromiumDriver implements BrowserDriver {
  private readonly launch: LaunchBrowser;
  private readonly startUrl: string;
  private readonly log: (msg: string) => void;
  private readonly upListeners: (() => void)[] = [];
  private run?: Run;
  private running = false;
  private restart?: NodeJS.Timeout;
  private restarts = 0;

  constructor(opts: { launch: LaunchBrowser; startUrl: string; log: (msg: string) => void }) {
    this.launch = opts.launch;
    this.startUrl = opts.startUrl;
    this.log = opts.log;
  }

  get up(): boolean {
    return this.run?.upAt !== undefined && !this.run.dead;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    if (!this.run) this.spawn();
  }

  async stop(): Promise<void> {
    this.running = false;
    clearTimeout(this.restart);
    const run = this.run;
    if (!run) return;
    this.abandon(run);
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      run.gone,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, STOP_MS);
      }),
    ]);
    clearTimeout(timer);
  }

  onUp(cb: () => void): void {
    this.upListeners.push(cb);
  }

  async navigate(url: string): Promise<void> {
    await this.go(this.ready(), "Page.navigate", { url });
  }

  async reload(): Promise<void> {
    await this.go(this.ready(), "Page.reload");
  }

  async back(): Promise<void> {
    await this.step(-1);
  }

  async forward(): Promise<void> {
    await this.step(1);
  }

  async showCover(html: string): Promise<void> {
    const run = this.ready();
    await this.inOrder(run, async () => {
      try {
        await this.placeCover(run, html);
      } catch (err) {
        await this.clearStrays(run);
        throw err;
      }
    });
  }

  async hideCover(): Promise<void> {
    const run = this.ready();
    await this.inOrder(run, async () => {
      const cover = run.cover;
      if (!cover) return;
      try {
        await this.send(run, "Target.activateTarget", { targetId: run.target });
        // Behind the page from here on: nothing may bring it forward again.
        run.cover = undefined;
        await this.send(run, "Target.closeTarget", { targetId: cover.targetId });
      } catch (err) {
        await this.clearStrays(run);
        if (run.dead) throw err;
      }
    });
  }

  async clearCache(): Promise<void> {
    const run = this.ready();
    await this.send(run, "Network.clearBrowserCache", {}, run.session);
  }

  async clearCookies(): Promise<void> {
    const run = this.ready();
    await this.send(run, "Network.clearBrowserCookies", {}, run.session);
  }

  async screenshot(): Promise<Buffer> {
    return this.capture(this.ready(), 70);
  }

  private capture(run: Run, quality: number): Promise<Buffer> {
    // Queued with the cover, because capturing a tab that is not in front often never answers.
    return this.inOrder(run, async () => {
      const { data } = await this.send<{ data: string }>(
        run,
        "Page.captureScreenshot",
        { format: "jpeg", quality },
        run.cover?.session ?? run.session,
      );
      return Buffer.from(data, "base64");
    });
  }

  private spawn(): void {
    let proc: BrowserProcess;
    try {
      proc = this.launch();
    } catch (err) {
      this.log(`Chromium did not launch: ${reason(err)}`);
      this.scheduleRestart();
      return;
    }
    let markGone = () => {};
    const gone = new Promise<void>((resolve) => {
      markGone = resolve;
    });
    const run: Run = {
      proc,
      cdp: new CdpClient(proc.input, proc.output),
      gone,
      markGone,
      dead: false,
      target: "",
      coverQueue: Promise.resolve(),
      popups: new Map(),
      opens: [],
      commands: 0,
      dialogOpen: false,
    };
    this.run = run;
    proc.onExit(() => this.exited(run));
    const closed = () => this.abandon(run, "the pipe closed");
    proc.input.on("end", closed).on("close", closed).on("error", closed);
    run.cdp.on((e) => {
      if (run === this.run && !run.dead) {
        this.handle(run, e.method, e.params as EventParams, e.sessionId);
      }
    });
    this.setUp(run).catch((err) => this.abandon(run, `it did not start: ${reason(err)}`));
  }

  private async setUp(run: Run): Promise<void> {
    run.target = await this.findPage(run);
    await this.send(run, "Target.setDiscoverTargets", { discover: true });
    // Attached by hand: auto-attach freezes a page that calls window.open.
    run.session = await this.attach(run, run.target);
    await this.send(run, "Page.enable", {}, run.session);
    await this.send(run, "Network.enable", {}, run.session);
    await this.send(run, "Inspector.enable", {}, run.session);
    if (run.dead) return;
    run.upAt = Date.now();
    this.watch(run);
    // Wanted until it loads: an attempt can be refused outright or come to nothing.
    run.wanted = this.startUrl;
    this.go(run, "Page.navigate", { url: this.startUrl }).catch((err) =>
      this.log(`The start page was not opened: ${reason(err)}`),
    );
    for (const cb of this.upListeners) {
      try {
        cb();
      } catch (err) {
        this.log(`A start-up listener failed: ${reason(err)}`);
      }
    }
  }

  // A frozen browser keeps its process and pipe, so only silence shows it. The picture can also
  // freeze alone, after the graphics driver refused some: Chromium still answers and accepts
  // commands, but a screenshot, which needs a newly drawn picture, never comes.
  private watch(run: Run): void {
    const giveUpAfterFailures = (why: string) => {
      let failures = 0;
      return [
        () => {
          failures = 0;
        },
        () => {
          if (++failures === CHECK_FAILURES) this.abandon(run, why);
        },
      ] as const;
    };
    const answers = giveUpAfterFailures("it stopped answering");
    const pictures = giveUpAfterFailures("the picture is frozen");
    run.health = setInterval(() => {
      this.send(run, "Browser.getVersion").then(...answers);
      // An open dialog holds the page still until the next navigation.
      if (!run.dialogOpen) this.capture(run, CHECK_QUALITY).then(...pictures);
    }, CHECK_MS);
  }

  // A browser that has just started may not answer, or have its page, straight away.
  private async findPage(run: Run): Promise<string> {
    for (let attempt = 1; ; attempt++) {
      try {
        const { targetInfos } = await this.send<{ targetInfos: TargetInfo[] }>(
          run,
          "Target.getTargets",
        );
        const page = targetInfos.find((t) => t.type === "page");
        if (page) return page.targetId;
        throw new Error("Chromium has no page");
      } catch (err) {
        if (attempt === PAGE_ATTEMPTS || run.dead) throw err;
        await sleep(PAGE_WAIT_MS);
      }
    }
  }

  private async attach(run: Run, targetId: string): Promise<string> {
    const { sessionId } = await this.send<{ sessionId: string }>(run, "Target.attachToTarget", {
      targetId,
      flatten: true,
    });
    return sessionId;
  }

  /** Gives up on a process. The restart waits for its exit, so two never share the profile. */
  private abandon(run: Run, why?: string): void {
    if (run !== this.run || run.dead) return;
    run.dead = true;
    clearTimeout(run.retry);
    clearTimeout(run.crashRetry);
    clearInterval(run.health);
    for (const { timer } of run.popups.values()) clearTimeout(timer);
    if (why && this.running) this.log(`Stopping Chromium: ${why}`);
    run.cdp.close();
    run.proc.kill();
  }

  private exited(run: Run): void {
    if (run !== this.run) return;
    this.abandon(run, "it exited");
    this.run = undefined;
    run.markGone();
    if (run.upAt !== undefined && Date.now() - run.upAt >= HEALTHY_MS) this.restarts = 0;
    if (this.running) this.scheduleRestart();
  }

  private scheduleRestart(): void {
    const seconds = RESTART_SECONDS[Math.min(this.restarts++, RESTART_SECONDS.length - 1)] ?? 30;
    this.log(`Restarting Chromium in ${seconds} s`);
    this.restart = setTimeout(() => this.spawn(), seconds * 1000);
  }

  private ready(): Run {
    if (!this.run || !this.up) throw new BrowserDownError();
    return this.run;
  }

  private async send<T = unknown>(
    run: Run,
    method: string,
    params: object = {},
    sessionId?: string,
  ): Promise<T> {
    try {
      return await run.cdp.send<T>(method, params, sessionId);
    } catch (err) {
      throw err instanceof CdpClosedError ? new BrowserDownError() : err;
    }
  }

  /** A navigation command. Chromium answers only once the server does, so do not wait for that. */
  private async go(run: Run, method: string, params: object = {}): Promise<void> {
    const command = ++run.commands;
    const { loader } = run;
    clearTimeout(run.crashRetry);
    // Gives what was just asked for its full time before the failed address is retried.
    this.armRetry(run);
    if (run.dialogOpen) {
      run.dialogOpen = false;
      this.send(run, "Page.handleJavaScriptDialog", { accept: false }, run.session).catch((err) =>
        this.log(`A dialog was not dismissed: ${reason(err)}`),
      );
    }
    const sent = this.send<{ loaderId?: string; errorText?: string }>(
      run,
      method,
      params,
      run.session,
    );
    if (method === "Page.navigate") {
      sent.then(
        ({ loaderId, errorText }) => {
          // No loader means Chromium only moved within the page on screen, which may be an
          // error page, so ask for it again.
          if (loaderId || errorText || command !== run.commands || loader !== run.loader) return;
          this.send(run, "Page.reload", {}, run.session).catch((err) =>
            this.log(`The page was not reloaded: ${reason(err)}`),
          );
        },
        () => {}, // Reported by the race below, or too late to matter.
      );
    }
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        sent,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, NAVIGATION_WAIT_MS);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async step(by: -1 | 1): Promise<void> {
    const run = this.ready();
    const { currentIndex, entries } = await this.send<{
      currentIndex: number;
      entries: { id: number; url: string }[];
    }>(run, "Page.getNavigationHistory", {}, run.session);
    const entry = entries[currentIndex + by];
    // Skips the about:blank Chromium starts on, which would leave the screen empty.
    if (!entry || !isWebUrl(entry.url)) return;
    await this.go(run, "Page.navigateToHistoryEntry", { entryId: entry.id });
  }

  private inOrder<T>(run: Run, task: () => Promise<T>): Promise<T> {
    const result = run.coverQueue.then(task);
    run.coverQueue = result.catch(() => {});
    return result;
  }

  private async placeCover(run: Run, html: string): Promise<void> {
    if (!run.cover) {
      const { targetId } = await this.send<{ targetId: string }>(run, "Target.createTarget", {
        url: "about:blank",
      });
      const session = await this.attach(run, targetId);
      await this.send(run, "Page.enable", {}, session);
      run.cover = { targetId, session };
    }
    const { targetId, session } = run.cover;
    const { frameTree } = await this.send<{ frameTree: { frame: { id: string } } }>(
      run,
      "Page.getFrameTree",
      {},
      session,
    );
    await this.send(run, "Page.setDocumentContent", { frameId: frameTree.frame.id, html }, session);
    await this.send(run, "Target.activateTarget", { targetId });
  }

  // Asks Chromium what exists: a tab whose creation timed out has no id here.
  private async clearStrays(run: Run): Promise<void> {
    run.cover = undefined;
    try {
      const { targetInfos } = await this.send<{ targetInfos: TargetInfo[] }>(
        run,
        "Target.getTargets",
      );
      for (const { type, targetId, openerId } of targetInfos) {
        if (type === "page" && !openerId && targetId !== run.target) {
          await this.send(run, "Target.closeTarget", { targetId });
        }
      }
      await this.send(run, "Target.activateTarget", { targetId: run.target });
    } catch (err) {
      this.abandon(run, `a failed cover could not be cleared: ${reason(err)}`);
    }
  }

  private handle(run: Run, method: string, params: EventParams, sessionId?: string): void {
    if (method === "Target.targetCreated" || method === "Target.targetInfoChanged") {
      this.popup(run, params.targetInfo);
    } else if (method === "Target.targetDestroyed") {
      const { targetId } = params;
      // A page can close itself, which leaves nothing to show it in.
      if (targetId === run.target) this.abandon(run, "the kiosk page was closed");
      if (targetId === run.cover?.targetId) run.cover = undefined;
      clearTimeout(run.popups.get(targetId)?.timer);
      run.popups.delete(targetId);
    } else if (method === "Target.targetCrashed") {
      // The kiosk page's own crash also arrives on its session, and is handled there.
      if (params.targetId === run.cover?.targetId) this.abandon(run, "the cover crashed");
    } else if (method === "Target.detachedFromTarget") {
      if (params.sessionId === run.session) this.abandon(run, "the kiosk page was detached");
    } else if (run.session && sessionId === run.session) {
      this.pageEvent(run, method, params);
    }
  }

  private pageEvent(run: Run, method: string, params: EventParams): void {
    if (method === "Inspector.targetCrashed") {
      this.pageCrashed(run);
    } else if (method === "Page.windowOpen") {
      // Also raised for a window.open that Chromium then blocks, which has no gesture.
      if (params.userGesture) this.announced(run, params.url);
    } else if (method === "Page.javascriptDialogOpening") {
      // Leaving the page is always allowed; any other dialog waits for the next navigation.
      if (params.type !== "beforeunload") run.dialogOpen = true;
      else {
        this.send(run, "Page.handleJavaScriptDialog", { accept: true }, run.session).catch((err) =>
          this.log(`A dialog was not accepted: ${reason(err)}`),
        );
      }
    } else if (method === "Page.javascriptDialogClosed") {
      run.dialogOpen = false;
    } else if (method === "Network.requestWillBeSent") {
      const { type, frameId, loaderId } = params;
      // A redirect repeats the loader it belongs to.
      if (type === "Document" && frameId === run.target && loaderId !== run.loader) {
        run.loader = loaderId;
        run.pendingSince = Date.now();
      }
    } else if (method === "Network.loadingFailed") {
      if (params.requestId === run.loader) run.pendingSince = undefined;
    } else if (method === "Network.responseReceived") {
      // An error page with a body loads like any other; only its status shows the failure.
      const { type, frameId, loaderId, response } = params;
      if (type !== "Document" || frameId !== run.target || this.outOfDate(run, loaderId)) return;
      run.pendingSince = undefined;
      if (response.status >= 500) {
        run.failedLoader = loaderId;
        this.failed(run, response.url, `HTTP ${response.status}`);
      }
    } else if (method === "Page.frameNavigated" && !params.frame.parentId) {
      const { unreachableUrl, loaderId, url, urlFragment = "" } = params.frame;
      if (loaderId === run.loader) run.pendingSince = undefined;
      const failure = unreachableUrl !== undefined || loaderId === run.failedLoader;
      if (failure) {
        if (this.outOfDate(run, loaderId)) return;
        this.failed(run, unreachableUrl ?? url + urlFragment, "error page");
      } else if (isWebUrl(url)) {
        run.wanted = undefined;
        clearTimeout(run.retry);
      }
    }
  }

  private outOfDate(run: Run, loaderId: string): boolean {
    return run.loader !== undefined && loaderId !== run.loader;
  }

  private failed(run: Run, url: string, why: string): void {
    if (run.dead || !isWebUrl(url)) return;
    this.log(`The page failed to load (${why}); retrying in ${RETRY_MS / 1000} s`);
    run.wanted = url;
    this.armRetry(run);
  }

  private armRetry(run: Run): void {
    // A command can resume after its run was given up on.
    if (run.dead) return;
    clearTimeout(run.retry);
    if (run.wanted !== undefined) run.retry = setTimeout(() => this.retry(run), RETRY_MS);
  }

  private retry(run: Run): void {
    const { wanted: url, pendingSince } = run;
    if (url === undefined) return;
    if (pendingSince !== undefined && Date.now() - pendingSince < PENDING_MS) {
      this.armRetry(run);
      return;
    }
    this.go(run, "Page.navigate", { url }).catch((err) =>
      this.log(`The page was not retried: ${reason(err)}`),
    );
  }

  // A page that crashes as it loads would otherwise reload in a tight loop.
  private pageCrashed(run: Run): void {
    run.dialogOpen = false;
    const now = Date.now();
    const again = run.crashedAt !== undefined && now - run.crashedAt < CRASH_LOOP_MS;
    run.crashedAt = now;
    if (!again) {
      this.log("The page crashed; reloading");
      this.reloadCrashed(run);
      return;
    }
    this.log(`The page crashed again; reloading in ${RETRY_MS / 1000} s`);
    clearTimeout(run.crashRetry);
    run.crashRetry = setTimeout(() => {
      // Counted from here, so the next crash of the same loop waits too.
      run.crashedAt = Date.now();
      this.reloadCrashed(run);
    }, RETRY_MS);
  }

  private reloadCrashed(run: Run): void {
    this.send(run, "Page.reload", {}, run.session).catch((err) =>
      this.abandon(run, `the crashed page could not be reloaded: ${reason(err)}`),
    );
  }

  // A link or window.open makes a tab nobody can close, so its address moves to the kiosk page.
  private announced(run: Run, address: string): void {
    if (run.upAt === undefined) return;
    const url = isWebUrl(address) ? address : undefined;
    const tab = [...run.popups].find(([, p]) => p.fromPage && !p.announced);
    if (!tab) run.opens.push({ url, at: Date.now() });
    else {
      const [targetId, popup] = tab;
      popup.announced = true;
      if (popup.loaded || !url) return;
      this.takeOver(run, targetId, popup);
    }
    if (url) this.openHere(run, url);
  }

  private popup(run: Run, info: TargetInfo): void {
    const { targetId, type, url, openerId } = info;
    // Our own cover has no opener.
    if (type !== "page" || !openerId) return;
    let popup = run.popups.get(targetId);
    if (!popup) {
      // A new tab takes the front, which must not lift a blackout.
      if (run.cover) this.bringToFront(run, run.cover.targetId);
      const timer = setTimeout(() => this.closePopup(run, targetId), POPUP_PENDING_MS);
      const fromPage = openerId === run.target;
      popup = { timer, fromPage, loaded: false, blank: false, announced: false };
      run.popups.set(targetId, popup);
      run.opens = run.opens.filter(({ at }) => Date.now() - at < OPEN_MATCH_MS);
      const open = fromPage ? run.opens.shift() : undefined;
      popup.announced = open !== undefined;
      // Already being loaded in the kiosk page, so the tab is only in the way.
      if (open?.url) this.takeOver(run, targetId, popup);
    }
    if (popup.loaded || run.upAt === undefined) return;
    if (isWebUrl(url)) {
      this.openHere(run, url);
      this.takeOver(run, targetId, popup);
    } else if (url !== "" && !popup.blank) {
      popup.blank = true;
      clearTimeout(popup.timer);
      popup.timer = setTimeout(() => this.closePopup(run, targetId), POPUP_EMPTY_MS);
    }
  }

  private openHere(run: Run, url: string): void {
    this.go(run, "Page.navigate", { url }).catch((err) =>
      this.log(`A new tab's page was not opened: ${reason(err)}`),
    );
  }

  /** Closes a tab whose address the kiosk page has. */
  private takeOver(run: Run, targetId: string, popup: Popup): void {
    popup.loaded = true;
    clearTimeout(popup.timer);
    this.closePopup(run, targetId);
  }

  private async closePopup(run: Run, targetId: string): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      const failure = await this.send(run, "Target.closeTarget", { targetId }).then(
        () => undefined,
        reason,
      );
      if (run.dead) return;
      // Whether or not it closed, the new tab must not stay in front.
      this.bringToFront(run, run.cover?.targetId ?? run.target);
      if (failure === undefined || !run.popups.has(targetId)) return;
      if (attempt === CLOSE_ATTEMPTS) {
        this.abandon(run, `a new tab could not be closed: ${failure}`);
        return;
      }
    }
  }

  private bringToFront(run: Run, targetId: string): void {
    this.send(run, "Target.activateTarget", { targetId }).catch((err) =>
      this.log(`A tab was not brought to the front: ${reason(err)}`),
    );
  }
}
