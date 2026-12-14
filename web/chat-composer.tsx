import { Box, Button, Paper, TextField } from "@mui/material";
import SendRounded from "@mui/icons-material/SendRounded";
import StopRounded from "@mui/icons-material/StopRounded";

export function ChatComposer({
  draft,
  onDraftChange,
  onSend,
  onStop,
  disabled,
  running,
  sendDisabled = false,
  floating = false,
}: {
  draft: string;
  onDraftChange: (value: string) => void;
  onSend: () => void;
  onStop: () => void;
  disabled: boolean;
  running: boolean;
  sendDisabled?: boolean;
  floating?: boolean;
}) {
  return (
    <Box
      sx={floating ? { minWidth: 0 } : {
        position: "sticky",
        bottom: 0,
        bgcolor: "background.paper",
        pt: 0.5,
      }}
    >
      <Paper elevation={floating ? 2 : 0} sx={{ position: "relative", width: "100%", borderRadius: "8px", backgroundImage: "none" }}>
        <TextField
          fullWidth
          placeholder="Message"
          value={draft}
          onChange={(event) => onDraftChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              if (!disabled && !running && !sendDisabled && draft.trim()) onSend();
            }
          }}
          multiline
          minRows={1}
          maxRows={6}
          disabled={disabled}
          sx={{
            "& .MuiOutlinedInput-root": {
              borderRadius: "8px",
              minHeight: 56,
              // The textarea's content and scrollbar end before the anchored button.
              padding: "12px 56px 12px 14px",
            },
            "& textarea": { overflowY: "auto" },
          }}
        />
        <Button
          variant="contained"
          onClick={running ? onStop : onSend}
          disabled={!running && (disabled || sendDisabled || !draft.trim())}
          aria-label={running ? "Stop generation" : "Send message"}
          sx={{
            position: "absolute",
            right: 8,
            bottom: 8,
            width: 40,
            height: 40,
            minWidth: 40,
            minHeight: 40,
            p: 0,
            borderRadius: "50%",
          }}
        >
          {running ? <StopRounded fontSize="small" /> : (
            <SendRounded fontSize="small" />
          )}
        </Button>
      </Paper>
    </Box>
  );
}
