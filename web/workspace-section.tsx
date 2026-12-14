import { Paper, Stack, Typography } from "@mui/material";
import { alpha } from "@mui/material/styles";
import type { ReactNode } from "react";

export function WorkspaceSection({
  title,
  children,
  actions,
  tinted = false,
}: {
  title?: string;
  children?: ReactNode;
  actions?: ReactNode;
  tinted?: boolean;
}) {
  return (
    <Paper
      component="section"
      variant="outlined"
      sx={{
        p: { xs: 2, sm: 3 },
        bgcolor: tinted
          ? (theme) => alpha(theme.palette.primary.main, 0.1)
          : undefined,
        borderColor: "divider",
      }}
    >
      {actions ? (
        <Stack direction="row" alignItems="center" justifyContent="space-between" flexWrap="wrap" gap={1} mb={2}>
          <Typography variant="h5" component="h2">{title}</Typography>
          <Stack direction="row" flexWrap="wrap" gap={1}>{actions}</Stack>
        </Stack>
      ) : title ? (
        <Typography variant="h5" component="h2" mb={2}>{title}</Typography>
      ) : null}
      {children}
    </Paper>
  );
}
