// ABOUTME: Picks how to link an Atmosphere account: make one with a listed host, or sign in with a handle.
// ABOUTME: Shared by the extension's settings and the wewere.online link page so both look and read the same.

import { useState, type FormEvent } from "react";
import { ATMOSPHERE_HOSTS, type AtmosphereHost } from "../utils/atprotoHosts";
import "./AtmosphereAccountPicker.scss";

interface AtmosphereAccountPickerProps {
  /** Make a new account with this host, then come back. */
  onCreate: (host: AtmosphereHost) => void;
  /** Sign in with an existing handle. */
  onSignIn: (handle: string) => void;
  busy?: boolean;
  /** Start on the handle form, for people who said they have an account. */
  startWithHandle?: boolean;
}

export function AtmosphereAccountPicker({
  onCreate,
  onSignIn,
  busy = false,
  startWithHandle = false,
}: AtmosphereAccountPickerProps) {
  const [mode, setMode] = useState<"hosts" | "handle">(
    startWithHandle ? "handle" : "hosts",
  );
  const [handle, setHandle] = useState("");

  const submitHandle = (event: FormEvent) => {
    event.preventDefault();
    const value = handle.trim().replace(/^@/, "");
    if (value) onSignIn(value);
  };

  if (mode === "handle") {
    return (
      <div className="atmosphere-picker">
        <h3 className="atmosphere-picker__title">Sign in with your account</h3>
        <form className="atmosphere-picker__handle" onSubmit={submitHandle}>
          <input
            type="text"
            name="handle"
            aria-label="Your handle"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="you.bsky.social"
            value={handle}
            onChange={(event) => setHandle(event.target.value)}
            disabled={busy}
            required
          />
          <button type="submit" disabled={busy}>
            Link
          </button>
        </form>
        <div className="atmosphere-picker__footer">
          <button
            type="button"
            className="atmosphere-picker__switch"
            onClick={() => setMode("hosts")}
          >
            Make a new account instead
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="atmosphere-picker">
      <h3 className="atmosphere-picker__title">Where should it live?</h3>
      <p className="atmosphere-picker__lead">
        Your account lives with a host you choose. You make it on their page,
        then come straight back.
      </p>
      <ul className="atmosphere-picker__hosts">
        {ATMOSPHERE_HOSTS.map((host, index) => (
          <li key={host.id}>
            <button
              type="button"
              className="atmosphere-picker__host"
              data-first={index === 0 || undefined}
              onClick={() => onCreate(host)}
              disabled={busy}
            >
              <span className="atmosphere-picker__host-name">
                {host.name}
                {host.note && (
                  <span className="atmosphere-picker__host-note">
                    {" "}
                    · {host.note}
                  </span>
                )}
              </span>
              <span className="atmosphere-picker__host-meta">
                {host.domain} · {host.country}
              </span>
              <span
                className="atmosphere-picker__host-arrow"
                aria-hidden="true"
              >
                ↗
              </span>
            </button>
          </li>
        ))}
      </ul>
      <div className="atmosphere-picker__footer">
        <button
          type="button"
          className="atmosphere-picker__switch"
          onClick={() => setMode("handle")}
        >
          I already have an account
        </button>
        <span>You can move hosts later.</span>
      </div>
    </div>
  );
}
