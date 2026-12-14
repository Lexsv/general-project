import {
  Box,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Typography,
} from "@mui/material";

export function ExecutionTable({
  title,
  rows,
  basis = 260,
  labelHeading = "Metric",
  labelWidth = "52%",
  compact = false,
  monospace = false,
  hideTitle = false,
}: {
  title: string;
  rows: { label: string; value: string; note?: string }[];
  basis?: number;
  labelHeading?: string;
  labelWidth?: string;
  compact?: boolean;
  monospace?: boolean;
  hideTitle?: boolean;
}) {
  return (
    <Box
      component="section"
      aria-label={title}
      sx={{ flex: `1 1 ${basis}px`, minWidth: 0 }}
    >
      {!hideTitle && (
        <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
          {title}
        </Typography>
      )}
      <Table
        size="small"
        aria-label={`${title} execution metrics`}
        sx={{
          tableLayout: "fixed",
          "& th,& td": {
            px: 1,
            py: compact ? 0.35 : 0.5,
            fontSize: 12,
            verticalAlign: "top",
            overflowWrap: "anywhere",
            borderColor: "divider",
          },
          "& tbody tr:last-child th,& tbody tr:last-child td": {
            borderBottom: 0,
          },
        }}
      >
        <TableHead>
          <TableRow>
            <TableCell
              sx={{
                width: labelWidth,
                color: "text.secondary",
                bgcolor: "action.hover",
              }}
            >
              {labelHeading}
            </TableCell>
            <TableCell
              sx={{ color: "text.secondary", bgcolor: "action.hover" }}
            >
              Value
            </TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.label}>
              <TableCell
                component="th"
                scope="row"
                sx={{
                  fontWeight: 400,
                  color: "text.secondary",
                  ...(monospace ? { fontFamily: "monospace" } : {}),
                }}
              >
                {row.label}
              </TableCell>
              <TableCell
                sx={{
                  fontWeight: monospace ? 400 : 600,
                  fontVariantNumeric: "tabular-nums",
                  ...(monospace
                    ? { fontFamily: "monospace", whiteSpace: "pre-wrap" }
                    : compact
                      ? {
                          whiteSpace:
                            row.value.length <= 16 ? "nowrap" : "normal",
                        }
                      : {}),
                }}
              >
                {row.value}
                {row.note && (
                  <Typography
                    variant="caption"
                    color="text.secondary"
                    display="block"
                    sx={{ fontWeight: 400, lineHeight: 1.35 }}
                  >
                    {row.note}
                  </Typography>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Box>
  );
}
