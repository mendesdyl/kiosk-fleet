const ENTITIES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

const escapeHtml = (value: string): string => value.replace(/[&<>"']/g, (c) => ENTITIES[c] ?? c);

/** The blackout page: one element covering the window, with no scripts. */
export function coverHtml(c: { text: string; background: string; foreground: string }): string {
  const colours = `background:${escapeHtml(c.background)};color:${escapeHtml(c.foreground)}`;
  return `<!doctype html>
<meta charset="utf-8">
<style>
html,body{margin:0;overflow:hidden;user-select:none}
div{position:fixed;inset:0;overflow:hidden;display:flex;align-items:center;justify-content:center;padding:5vmin;box-sizing:border-box;text-align:center;white-space:pre-wrap;overflow-wrap:anywhere;font:6vmin sans-serif}
</style>
<div style="${colours}">${escapeHtml(c.text)}</div>
`;
}
