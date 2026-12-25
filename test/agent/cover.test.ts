import { describe, expect, it } from "vitest";
import { coverHtml } from "../../agent/src/cover.js";

const colours = { background: "#000000", foreground: "#FFFFFF" };

describe("coverHtml", () => {
  it("shows the text as text, never markup", () => {
    const html = coverHtml({ text: "<img src=x onerror=1>", ...colours });
    expect(html).toContain("&lt;img");
    expect(html).not.toContain("<img");
  });

  it("escapes ampersands and quotes", () => {
    const html = coverHtml({ text: `a &lt; "b" 'c'`, ...colours });
    expect(html).toContain("a &amp;lt; &quot;b&quot; &#39;c&#39;");
  });

  it("uses the colours and cannot be broken out of through them", () => {
    const html = coverHtml({ text: "", background: "#112233", foreground: '"><script>' });
    expect(html).toContain("#112233");
    expect(html).not.toContain("<script");
  });

  it("fills the window without scrollbars or selection", () => {
    const html = coverHtml({ text: "Closed", ...colours });
    expect(html).toContain("position:fixed;inset:0");
    expect(html).toContain("overflow:hidden");
    expect(html).toContain("user-select:none");
  });
});
