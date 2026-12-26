// Small progressive enhancements. Everything works without this file except
// relative times, toast auto-dismiss, friendly error toasts and the device form's hints.
(() => {
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  function rel(iso) {
    const s = Math.round((new Date(iso).getTime() - Date.now()) / 1000);
    const a = Math.abs(s);
    if (a < 45) return a < 10 ? "just now" : rtf.format(s, "second");
    if (a < 2700) return rtf.format(Math.round(s / 60), "minute");
    if (a < 64800) return rtf.format(Math.round(s / 3600), "hour");
    return rtf.format(Math.round(s / 86400), "day");
  }
  function updateTimes(root) {
    for (const el of (root || document).querySelectorAll("time[data-rel]")) {
      el.textContent = rel(el.getAttribute("datetime"));
    }
  }

  function toast(kind, title, body) {
    const box = document.getElementById("toasts");
    if (!box) return;
    const t = document.createElement("div");
    t.className = `toast ${kind}`;
    t.setAttribute("role", "status");
    const strong = document.createElement("strong");
    strong.textContent = title;
    t.appendChild(strong);
    if (body) {
      const p = document.createElement("p");
      p.textContent = body;
      t.appendChild(p);
    }
    box.prepend(t);
    arm(t);
  }

  function arm(t) {
    if (t.dataset.armed) return;
    t.dataset.armed = "1";
    t.addEventListener("click", () => t.remove());
    const ms = t.classList.contains("ok") ? 4000 : 9000;
    setTimeout(() => {
      t.classList.add("leaving");
      setTimeout(() => t.remove(), 300);
    }, ms);
  }

  // Each app has its own usual port and name for its token. A port typed by hand is kept.
  function followApp(form) {
    const app = form.elements.namedItem("provider");
    const port = form.elements.namedItem("port");
    const label = document.getElementById("token-label");
    let usual = app.selectedOptions[0]?.dataset.port;
    app.addEventListener("change", () => {
      const { port: next, tokenLabel } = app.selectedOptions[0].dataset;
      if (port.value === "" || port.value === usual) port.value = next;
      usual = next;
      if (label) label.textContent = tokenLabel;
    });
  }

  document.addEventListener("DOMContentLoaded", () => {
    updateTimes();
    const deviceForm = document.getElementById("device-form");
    if (deviceForm) followApp(deviceForm);
    setInterval(updateTimes, 15000);

    document.addEventListener("submit", (e) => {
      const form = e.target;
      const msg = form instanceof HTMLFormElement && form.dataset.confirm;
      if (msg && !window.confirm(msg)) e.preventDefault();
    });

    document.body.addEventListener("htmx:afterSwap", (e) => {
      updateTimes(e.detail.target);
      for (const t of document.querySelectorAll("#toasts .toast")) arm(t);
    });

    document.body.addEventListener("htmx:responseError", (e) => {
      const xhr = e.detail.xhr;
      if (xhr.status === 401) {
        window.location.reload();
        return;
      }
      let msg = `HTTP ${xhr.status}`;
      try {
        msg = JSON.parse(xhr.responseText).error || msg;
      } catch {}
      toast("err", "Request failed", msg);
    });

    document.body.addEventListener("htmx:sendError", () => {
      toast("err", "Network error", "The dashboard could not be reached.");
    });
  });
})();
