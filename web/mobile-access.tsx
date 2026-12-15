import { useEffect, useRef, useState } from "react";
import { Alert, Button, Paper, TextField } from "@mui/material";
import VerifiedUserOutlined from "@mui/icons-material/VerifiedUserOutlined";
import WarningAmber from "@mui/icons-material/WarningAmber";
import Mobile from "./mobile";

export default function MobileAccess({ initial }: { initial: string }) {
  const [state, set] = useState(initial);
  const [pending, busy] = useState(false);
  const [error, fail] = useState("");
  const lock = useRef(false);
  const [revision, reset] = useState(0);
  const end = () => {
    set("ended");
    fail("");
  };
  useEffect(() => {
    if (state !== "MOBILE") return;
    const c = new AbortController();
    async function check() {
      if (document.hidden) return;
      try {
        const r = await fetch("/api/access", {
          cache: "no-store",
          signal: c.signal,
        });
        if (r.status === 401 || (r.ok && (await r.json()).role !== "MOBILE"))
          end();
      } catch {
        /* A connection failure alone does not revoke a session. */
      }
    }
    document.addEventListener("visibilitychange", check);
    window.addEventListener("online", check);
    return () => {
      c.abort();
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("online", check);
    };
  }, [state]);
  async function connect(code?: string) {
    if (lock.current) return;
    lock.current = true;
    busy(true);
    fail("");
    try {
      if (code) {
        const r = await fetch("/api/access/mobile", {
          method: "POST",
          redirect: "error",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code }),
        });
        if (r.status === 403) {
          fail(
            "Code not accepted. Check the code or ask the owner for a new one.",
          );
          return;
        }
        if (!r.ok) throw Error();
      }
      const r = await fetch("/api/access", {
        cache: "no-store",
        redirect: "error",
      });
      if (!r.ok) throw Error();
      const { role } = await r.json();
      if (code && role !== "MOBILE") throw Error();
      set(role ?? "pair");
    } catch {
      set("offline");
      fail(
        code
          ? "Pairing unconfirmed. Check the connection before requesting another code."
          : "",
      );
    } finally {
      lock.current = false;
      busy(false);
    }
  }
  if (state === "MOBILE")
    return (
      <Mobile key={revision} end={end} refresh={() => reset((r) => r + 1)} />
    );
  const ended = state === "ended",
    offline = state === "offline";
  return (
    <main className="gp-mobile access">
      <Paper variant="outlined" className="card">
        <span className="badge">
          {offline ? <WarningAmber /> : <VerifiedUserOutlined />}
        </span>
        <h1>
          {ended
            ? "Pair this device again"
            : offline
              ? "Can’t reach the server"
              : "Pair your phone"}
        </h1>
        <p>
          {ended
            ? "Your session ended. Ask your server owner for a new one-time code."
            : offline
              ? "Check your connection and try again. If the address changed, open Server settings."
              : "Enter the one-time code from your server owner. It expires after 5 minutes."}
        </p>
        {error && <Alert severity="error">{error}</Alert>}
        {ended ? (
          <Button variant="contained" onClick={() => set("pair")}>
            Enter a new code
          </Button>
        ) : offline ? (
          <Button
            variant="contained"
            disabled={pending}
            onClick={() => void connect()}
          >
            {pending ? "Connecting…" : "Retry connection"}
          </Button>
        ) : state === "ADMIN" ? (
          <Alert severity="warning">
            Use a separate mobile browser profile.
          </Alert>
        ) : (
          <form
            autoComplete="off"
            onSubmit={(e) => {
              e.preventDefault();
              const code = String(
                new FormData(e.currentTarget).get("code"),
              ).trim();
              e.currentTarget.reset();
              if (code) void connect(code);
            }}
          >
            <label htmlFor="pair">Pairing code</label>
            <TextField
              fullWidth
              id="pair"
              name="code"
              placeholder="Enter or paste code"
              autoComplete="off"
              type="password"
              required
              disabled={pending}
            />
            <Button type="submit" variant="contained" disabled={pending}>
              {pending ? "Pairing…" : "Pair device"}
            </Button>
          </form>
        )}
      </Paper>
      {state === "pair" && (
        <p className="connected">Connected to the selected server</p>
      )}
    </main>
  );
}
