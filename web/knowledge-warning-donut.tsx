import { Box, Typography } from "@mui/material";
import type { Strategy } from "../shared/knowledge-chunk-config";
export const warningChartColors = {
  warning: "#ed8b23",
  clear: "#b8ddc8",
  unavailable: "#e5e7eb",
};
// Presentation only: counts come from the existing persisted batch summaries.
export function WarningDonut({
  kind,
  strategy,
  affected,
  total,
}: {
  kind: "Structural" | "Context";
  strategy: Strategy;
  affected: number | null | undefined;
  total: number | null | undefined;
}) {
  const knownTotal =
    typeof total === "number" && Number.isSafeInteger(total) && total >= 0;
  const knownAffected =
    typeof affected === "number" &&
    Number.isSafeInteger(affected) &&
    affected >= 0;
  const measured =
    knownTotal && total > 0 && knownAffected && affected <= total;
  const percentage = measured ? (100 * affected) / total : null;
  const empty = knownTotal && total === 0;
  const status = empty
    ? "No chunks"
    : percentage === null
      ? "Unavailable"
      : `${percentage.toFixed(1)}%`;
  const counts = `${knownAffected ? affected : "Unavailable"} / ${knownTotal ? total : "Unavailable"} chunks`;
  return (
    <Box component="figure" sx={{ m: 0, minWidth: 0, textAlign: "center" }}>
      <Typography
        component="figcaption"
        variant="caption"
        sx={{ fontWeight: 600 }}
      >
        {strategy}
      </Typography>
      <Box
        component="svg"
        role="img"
        aria-label={`${kind} warnings — ${strategy}: ${status}; ${counts}`}
        viewBox="0 0 120 120"
        sx={{
          display: "block",
          width: 112,
          height: 112,
          maxWidth: "100%",
          mx: "auto",
          my: 0.5,
          color: "text.primary",
        }}
      >
        <circle
          cx="60"
          cy="60"
          r="44"
          fill="none"
          stroke={
            measured ? warningChartColors.clear : warningChartColors.unavailable
          }
          strokeWidth="12"
        />
        {percentage !== null && (
          <circle
            cx="60"
            cy="60"
            r="44"
            fill="none"
            stroke={warningChartColors.warning}
            strokeWidth="12"
            pathLength="100"
            strokeDasharray={`${percentage} ${100 - percentage}`}
            transform="rotate(-90 60 60)"
          />
        )}
        <text
          x="60"
          y="60"
          textAnchor="middle"
          dominantBaseline="central"
          fill="currentColor"
          fontSize="17"
          fontWeight="600"
          aria-hidden="true"
        >
          {percentage === null ? "—" : `${percentage.toFixed(1)}%`}
        </text>
      </Box>
      <Typography variant="caption" display="block">
        {counts} with warnings
      </Typography>
      {percentage === null && (
        <Typography variant="caption" color="text.secondary" display="block">
          {status}
        </Typography>
      )}
    </Box>
  );
}
