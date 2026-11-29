import type { MockKioskerOptions } from "./kiosker.js";

/** Fake fleet used by `pnpm run mock` and `pnpm run mock:seed`. Placeholder names only. */
export const MOCK_FLEET: (MockKioskerOptions & { group: string; note: string })[] = [
  { name: "Living room", port: 18081, token: "mock-token-1", group: "House A", note: "healthy" },
  {
    name: "Kitchen",
    port: 18082,
    token: "mock-token-2",
    slowMs: 2500,
    group: "House A",
    note: "slow (2.5 s)",
  },
  {
    name: "Hallway",
    port: 18083,
    token: "mock-token-3",
    foreground: false,
    group: "House B",
    note: "Kiosker in background (no answer)",
  },
  {
    name: "Office",
    port: 18084,
    token: "mock-token-4",
    allowedIps: ["100.64.0.10"],
    group: "House B",
    note: "IP filter blocks you (403)",
  },
  {
    name: "Garage",
    port: 18085,
    token: "mock-token-5",
    offline: true,
    group: "House C",
    note: "offline (connection refused)",
  },
  {
    name: "Bedroom",
    port: 18086,
    token: "mock-token-6",
    battery: 14,
    charging: false,
    group: "House C",
    note: "low battery, unplugged",
  },
];

export const MOCK_CONTROL_PORT = 18080;
