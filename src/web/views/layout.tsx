import { raw } from "hono/html";
import type { Child } from "hono/jsx";
import type { User } from "../../auth/types.js";
import type { FeatureFlags } from "../../config/env.js";
import { APP_TITLE } from "../../meta.js";
import { assetUrl } from "../assets.js";

export interface ViewCtx {
  user: User;
  csrf: string;
  features: FeatureFlags;
  readOnly: boolean;
  /** Admin and not read-only: may send commands and edit. */
  canAct: boolean;
  isAdmin: boolean;
  authMode: string;
  timezone: string;
  hasLogout: boolean;
}

const HTMX_CONFIG = JSON.stringify({
  includeIndicatorStyles: false,
  allowEval: false,
  allowScriptTags: false,
  defaultSwapStyle: "innerHTML",
});

export function Head({ title }: { title: string }) {
  return (
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
      <meta name="color-scheme" content="light dark" />
      <meta name="theme-color" content="#111827" />
      <meta name="htmx-config" content={HTMX_CONFIG} />
      <meta name="apple-mobile-web-app-capable" content="yes" />
      <meta name="apple-mobile-web-app-title" content={APP_TITLE} />
      <title>{title === APP_TITLE ? title : `${title} · ${APP_TITLE}`}</title>
      <link rel="manifest" href="/manifest.webmanifest" />
      <link rel="icon" href={assetUrl("icon.svg")} type="image/svg+xml" />
      <link rel="apple-touch-icon" href={assetUrl("icon-192.png")} />
      <link rel="stylesheet" href={assetUrl("app.css")} />
      <script src={assetUrl("htmx.min.js")} defer></script>
      <script src={assetUrl("sse.js")} defer></script>
      <script src={assetUrl("app.js")} defer></script>
    </head>
  );
}

/** A whole page. Without the doctype, browsers use their old quirks-mode layout. */
function Page({ children }: { children: Child }) {
  return (
    <>
      {raw("<!doctype html>")}
      <html lang="en">{children}</html>
    </>
  );
}

export function Layout(props: { v: ViewCtx; title: string; active?: string; children: Child }) {
  const { v } = props;
  const nav: { href: string; label: string; show: boolean }[] = [
    { href: "/", label: "Devices", show: true },
    { href: "/schedules", label: "Schedules", show: v.features.schedules },
    { href: "/activity", label: "Activity", show: v.features.activityLog },
    { href: "/settings", label: "Settings", show: v.isAdmin },
  ];
  return (
    <Page>
      <Head title={props.title} />
      <body hx-headers={JSON.stringify({ "X-CSRF-Token": v.csrf })} data-csrf={v.csrf}>
        <header class="topbar">
          <a href="/" class="brand">
            <img src={assetUrl("icon.svg")} alt="" width="28" height="28" />
            <span>{APP_TITLE}</span>
          </a>
          <nav>
            {nav
              .filter((n) => n.show)
              .map((n) => (
                <a href={n.href} aria-current={props.active === n.href ? "page" : undefined}>
                  {n.label}
                </a>
              ))}
          </nav>
          <div class="who">
            <span title={`Signed in via ${v.authMode}`}>
              {v.user.name}
              {v.user.role === "viewer" ? " (viewer)" : ""}
            </span>
            {v.hasLogout && (
              <form method="post" action="/logout" class="inline">
                <input type="hidden" name="_csrf" value={v.csrf} />
                <button type="submit" class="link">
                  Sign out
                </button>
              </form>
            )}
          </div>
        </header>
        {v.readOnly && (
          <div class="banner">Read-only mode: status only, commands are disabled.</div>
        )}
        {!v.readOnly && v.user.role === "viewer" && (
          <div class="banner subtle">You have view-only access.</div>
        )}
        <main hx-ext="sse" sse-connect="/events">
          {props.children}
        </main>
        <div id="toasts" aria-live="polite"></div>
      </body>
    </Page>
  );
}

export function Bare(props: { title: string; children: Child }) {
  return (
    <Page>
      <Head title={props.title} />
      <body>
        <main class="narrow">{props.children}</main>
      </body>
    </Page>
  );
}

export function RelTime({
  ms,
  never = "never",
}: {
  ms: number | null | undefined;
  never?: string;
}) {
  if (!ms) return <span class="muted">{never}</span>;
  const iso = new Date(ms).toISOString();
  return (
    <time datetime={iso} data-rel title={iso}>
      {iso.slice(11, 16)} UTC
    </time>
  );
}

export function CmdButton(props: {
  target: "device" | "group" | "all";
  targetId?: number | null;
  action: string;
  label: string;
  confirm?: string;
  variant?: string;
  params?: Record<string, unknown>;
}) {
  const vals: Record<string, unknown> = {
    target: props.target,
    action: props.action,
    ...(props.params ?? {}),
  };
  if (props.targetId !== undefined && props.targetId !== null) vals.targetId = props.targetId;
  return (
    <button
      type="button"
      class={`btn ${props.variant ?? ""}`}
      hx-post="/commands"
      hx-vals={JSON.stringify(vals)}
      hx-target="#toasts"
      hx-swap="afterbegin"
      hx-confirm={props.confirm}
      hx-disabled-elt="this"
    >
      {props.label}
    </button>
  );
}

export function Csrf({ v }: { v: ViewCtx }) {
  return <input type="hidden" name="_csrf" value={v.csrf} />;
}
