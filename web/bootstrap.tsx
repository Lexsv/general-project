import React, { lazy, Suspense, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Alert,
  Box,
  Button,
  CssBaseline,
  Paper,
  Stack,
  TextField,
  ThemeProvider,
  Typography,
} from "@mui/material";
import { theme } from "../shared/theme";

const Desktop = lazy(() => import("./main").then((m) => ({ default: m.App })));
const Mobile = lazy(() => import("./mobile-access"));
const mobile = location.pathname === "/mobile";

function Access() {
  const [state, set] = useState("loading");
  const [error, fail] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/access", { signal: controller.signal, cache: "no-store" })
      .then(async (r) => {
        if (!r.ok) throw Error();
        const { role, serverOnly } = await r.json();
        if (!controller.signal.aborted) document.documentElement.toggleAttribute("data-server-only", !!serverOnly);
        if (!controller.signal.aborted) set(role ?? "pair");
      })
      .catch(() => {
        if (!controller.signal.aborted) set("offline");
      });
    return () => controller.abort();
  }, []);
  if (state === "MOBILE" || (mobile && state !== "loading"))
    return <Mobile initial={state} />;
  if (state === "ADMIN" && !mobile) return <Desktop />;
  if (state === "loading") return <p role="status">Connecting…</p>;
  return (
    <Box
      sx={{ display: "grid", placeItems: "center", minHeight: "100dvh", p: 2 }}
    >
      <Paper variant="outlined" sx={{ p: 3, maxWidth: 380, width: "100%" }}>
        {state === "offline" ? (
          <Alert
            severity="error"
            action={<Button onClick={() => location.reload()}>Retry</Button>}
          >
            Server unavailable
          </Alert>
        ) : state === "ADMIN" ? (
          <Alert severity="warning">
            Use a separate mobile browser profile.
          </Alert>
        ) : (
          <Stack
            component="form"
            spacing={2}
            onSubmit={async (e) => {
              e.preventDefault();
              const code = String(
                new FormData(e.currentTarget).get("code"),
              ).trim();
              e.currentTarget.reset();
              fail(false);
              try {
                const response = await fetch(
                  "/api/access/" + (mobile ? "mobile" : "desktop"),
                  {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ code }),
                    redirect: "error",
                  },
                );
                if (!response.ok) throw Error();
                const paired = await response.json();
                const session = await fetch("/api/access", {
                  cache: "no-store",
                });
                if (!session.ok || (await session.json()).role !== paired.role)
                  throw Error();
                set(paired.role);
              } catch {
                fail(true);
              }
            }}
          >
            <Typography variant="h5">
              Pair {mobile ? "mobile" : "desktop"}
            </Typography>
            <Typography variant="body2" color="text.secondary">
              Use a one-time code from the server owner. Codes expire after five
              minutes.
            </Typography>
            <TextField
              label="Pairing code"
              type="password"
              autoComplete="off"
              name="code"
              required
            />
            {error && (
              <Alert severity="error">
                Pairing failed. Check your code and connection.
              </Alert>
            )}
            <Button variant="contained" type="submit">
              Pair device
            </Button>
          </Stack>
        )}
      </Paper>
    </Box>
  );
}
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <Suspense fallback={<p role="status">Loading…</p>}>
        <Access />
      </Suspense>
    </ThemeProvider>
  </React.StrictMode>,
);
