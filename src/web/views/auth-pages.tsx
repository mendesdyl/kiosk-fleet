import { APP_TITLE } from "../../meta.js";
import { Bare } from "./layout.js";

export function LoginPage({ returnTo, error }: { returnTo: string; error?: string }) {
  return (
    <Bare title="Sign in">
      <h1>{APP_TITLE}</h1>
      <form method="post" action="/login" class="stack">
        <input type="hidden" name="next" value={returnTo} />
        <label>
          Admin password
          <input
            type="password"
            name="password"
            autocomplete="current-password"
            required
            autofocus
          />
        </label>
        {error && <p class="err">{error}</p>}
        <button type="submit" class="btn primary big">
          Sign in
        </button>
      </form>
    </Bare>
  );
}

export function MessagePage(props: {
  title: string;
  message: string;
  link?: { href: string; label: string };
}) {
  return (
    <Bare title={props.title}>
      <h1>{props.title}</h1>
      <p>{props.message}</p>
      {props.link && (
        <p>
          <a class="btn primary" href={props.link.href}>
            {props.link.label}
          </a>
        </p>
      )}
    </Bare>
  );
}
