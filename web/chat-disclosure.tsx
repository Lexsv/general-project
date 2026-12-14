import { useId, type ReactNode } from "react";
import { Box } from "@mui/material";
import { toolExecutionTypeMeta } from "../shared/tool-execution-type";

// Tool inks are shared with the Built-in Tools table.
export const chatTypeColor = {
  manager: "#6941A5",
  library: toolExecutionTypeMeta.library.color,
  http: toolExecutionTypeMeta.http.color,
  function: toolExecutionTypeMeta.function.color,
} as const;

export const chatStatusColor = (status: string) =>
  status === "completed"
    ? "success.dark"
    : status === "failed"
      ? "error.main"
      : status === "running"
        ? "text.secondary"
        : status === "error"
          ? "warning.main"
          : "text.primary";

const summaryPadding = 0.4;

// Native details keeps each disclosure independent and keyboard accessible.
// Leaving the children mounted preserves a step's expansion when Logs is closed.
export function ChatDisclosure({
  label,
  children,
  failed = false,
}: {
  label: ReactNode;
  children?: ReactNode;
  failed?: boolean;
}) {
  const id = useId();
  if (children === undefined) return <Box sx={{ py: summaryPadding }}>{label}</Box>;
  return (
    <Box
      component="details"
      sx={{
        minWidth: 0,
        width: "100%",
        "& > summary": {
          cursor: "pointer",
          ...(failed ? {color:"error.main"} : {}),
          listStyle: "none",
          display: "flex",
          alignItems: "center",
          gap: 0.75,
          width: "fit-content",
          maxWidth: "100%",
          py: summaryPadding,
          borderRadius: 0.5,
          "&::-webkit-details-marker": { display: "none" },
          "&:focus-visible": {
            outline: "2px solid",
            outlineColor: "primary.main",
            outlineOffset: 3,
          },
        },
        "& > summary::after": {
          content: '""',
          flexShrink: 0,
          width: 6,
          height: 6,
          borderRight: "1.5px solid currentColor",
          borderBottom: "1.5px solid currentColor",
          transform: "rotate(-45deg)",
          transition: "transform .12s",
        },
        "&[open] > summary::after": { transform: "rotate(45deg)" },
      }}
    >
      <Box component="summary" aria-controls={id}>
        {label}
      </Box>
      <Box id={id} sx={{ pl: 1.75, pt: 0.5, minWidth: 0 }}>
        {children}
      </Box>
    </Box>
  );
}
