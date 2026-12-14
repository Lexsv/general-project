import { useState } from "react";
import { Box, Button, Typography } from "@mui/material";
import { JsonView } from "./json-view";
export function SnapshotJson({
  title,
  snapshot,
  expanded = false,
  missingText = "Unavailable — no captured payload was recorded for this execution.",
}: {
  title: string;
  snapshot?: unknown;
  expanded?: boolean;
  missingText?: string;
}) {
  const [notice, setNotice] = useState("");
  const json = snapshot ? JSON.stringify(snapshot, null, 2) : null;
  return (
    <Box
      component={expanded ? "section" : "details"}
      sx={{
        border: 1,
        borderColor: "divider",
        borderRadius: 1,
        p: 1,
        minWidth: 0,
        maxWidth: "100%",
      }}
    >
      <Box
        component={expanded ? "div" : "summary"}
        sx={{ cursor: "pointer", fontWeight: 600 }}
      >
        {title}
      </Box>
      {json ? (
        <>
          <Typography variant="caption">
            {(snapshot as {representation?:string} | null)?.representation === "stream-collected"
              ? "Assembled streaming response (not raw chunks)"
              : (snapshot as {representation?:string} | null)?.representation === "stream-chunks"
                ? "Captured streaming chunks (not assembled)"
              : (snapshot as {representation?:string} | null)?.representation === "body-not-captured"
                ? "Response body was not captured; transport metadata only."
              : "Captured JSON body (authentication data redacted)"}
          </Typography>
          <Button
            size="small"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(json);
                setNotice("JSON copied.");
              } catch {
                setNotice(
                  "Could not copy JSON. Select and copy the text below.",
                );
              }
            }}
          >
            Copy JSON
          </Button>
          {notice && (
            <Typography role="status" variant="caption">
              {notice}
            </Typography>
          )}
          <JsonView value={snapshot} editor />
        </>
      ) : (
        <Typography variant="body2" color="text.secondary">
          {missingText}
        </Typography>
      )}
    </Box>
  );
}
