import { isWebUrl } from "./config.js";

export type AgentCommand =
  | { type: "refresh" | "home" | "forward" | "backward" | "clearCache" | "clearCookies" }
  | { type: "loadUrl"; url: string }
  | { type: "blackout"; on: false }
  | {
      type: "blackout";
      on: true;
      text: string;
      background: string;
      foreground: string;
      expireSeconds: number;
    };

export type ParsedCommand =
  | { ok: true; command: AgentCommand }
  | { ok: false; status: 400 | 422; reason: string };

const MAX_EXPIRE_SECONDS = 7 * 86400;

const accept = (command: AgentCommand): ParsedCommand => ({ ok: true, command });
const invalid = (reason: string): ParsedCommand => ({ ok: false, status: 400, reason });
const unsupported = (type: string): ParsedCommand => ({
  ok: false,
  status: 422,
  reason: `${type} is not supported`,
});

const isColour = (value: unknown): value is string =>
  typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value);

const isWholeNumber = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;

function parseBlackout(input: Record<string, unknown>): ParsedCommand {
  const {
    on,
    text = "",
    background = "#000000",
    foreground = "#FFFFFF",
    icon = "",
    expireSeconds = 86400,
  } = input;
  if (typeof on !== "boolean") return invalid("on must be true or false");
  if (typeof text !== "string" || text.length > 200) {
    return invalid("text must be at most 200 characters");
  }
  if (!isColour(background) || !isColour(foreground)) return invalid("Colours must be #RRGGBB");
  if (typeof icon !== "string" || icon.length > 100) {
    return invalid("icon must be at most 100 characters");
  }
  if (!isWholeNumber(expireSeconds, 1, MAX_EXPIRE_SECONDS)) {
    return invalid(`expireSeconds must be a whole number from 1 to ${MAX_EXPIRE_SECONDS}`);
  }
  if (!on) return accept({ type: "blackout", on });
  return accept({ type: "blackout", on, text, background, foreground, expireSeconds });
}

/** Mirrors the dashboard's ActionSchema by hand, because the agent has no dependencies. */
export function parseCommand(raw: unknown): ParsedCommand {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return invalid("Command must be a JSON object");
  }
  const input = raw as Record<string, unknown>;
  const { type } = input;
  switch (type) {
    case "refresh":
    case "home":
    case "forward":
    case "backward":
    case "clearCache":
    case "clearCookies":
      return accept({ type });
    case "loadUrl": {
      const url = typeof input.url === "string" ? input.url.trim() : "";
      return isWebUrl(url)
        ? accept({ type, url })
        : invalid("url must be an http or https address");
    }
    case "blackout":
      return parseBlackout(input);
    case "screensaver":
      return ["enable", "disable", "dismiss"].includes(input.mode as string)
        ? unsupported(type)
        : invalid("mode must be enable, disable or dismiss");
    case "screenPower":
      return typeof input.on === "boolean"
        ? unsupported(type)
        : invalid("on must be true or false");
    case "brightness":
      return isWholeNumber(input.level, 0, 100)
        ? unsupported(type)
        : invalid("level must be a whole number from 0 to 100");
    default:
      return invalid("Unknown command type");
  }
}
