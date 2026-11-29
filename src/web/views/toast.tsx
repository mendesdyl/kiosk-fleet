import type { BatchResult } from "../../core/commands.js";
import { ACTION_INFO, type ActionKey } from "../../providers/capabilities.js";

export function Toast({
  kind,
  title,
  children,
}: {
  kind: "ok" | "err" | "warn";
  title: string;
  children?: unknown;
}) {
  return (
    <div class={`toast ${kind}`} role="status">
      <strong>{title}</strong>
      {children as never}
    </div>
  );
}

export function CommandToast({ r }: { r: BatchResult }) {
  const label = ACTION_INFO[r.action as ActionKey]?.label ?? r.action;
  const kind = r.failed > 0 ? (r.ok > 0 ? "warn" : "err") : r.ok === 0 ? "warn" : "ok";
  const single = r.results.length === 1 ? r.results[0] : undefined;
  if (single) {
    return (
      <Toast
        kind={kind}
        title={`${label}: ${single.deviceName} ${single.status === "ok" ? "✓" : single.status === "skipped" ? "skipped" : "failed"}`}
      >
        {single.message && <p>{single.message}</p>}
      </Toast>
    );
  }
  const parts = [`${r.ok} ok`];
  if (r.failed) parts.push(`${r.failed} failed`);
  if (r.skipped) parts.push(`${r.skipped} skipped`);
  return (
    <Toast kind={kind} title={`${label}: ${parts.join(", ")}`}>
      {r.results.some((x) => x.status !== "ok") && (
        <ul>
          {r.results
            .filter((x) => x.status !== "ok")
            .map((x) => (
              <li>
                {x.deviceName}: {x.message ?? x.status}
              </li>
            ))}
        </ul>
      )}
    </Toast>
  );
}
