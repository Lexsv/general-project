import { useState } from "react";
import { Box, Stack, Tooltip, Typography } from "@mui/material";
import type { EventDetails } from "../shared/monitoring";

const clock = (t: number) => new Date(t).toISOString().slice(11, 19);

// Positions use scrape timestamps, including empty time before and after samples.
export function Trend({
  points,
  context,
  label,
  format,
}: {
  points: [number, number][];
  context: EventDetails["infrastructure"];
  label: string;
  format: (value: number) => string;
}) {
  const [active, setActive] = useState<number | null>(null);
  const start = context.history!.from;
  const span = context.to - start;
  const interval = context.sampleSeconds * 1000;
  const values = points.map(([, v]) => v);
  const peak = Math.max(...values);
  const low = Math.min(...values);
  const coords = points.map(([time, rate]) => ({
    x: (100 * (time - start)) / span,
    y: peak ? 100 - (100 * rate) / peak : 100,
  }));
  const path = coords
    .map(({ x, y }, index) => {
      const contiguous =
        index > 0 && points[index][0] - points[index - 1][0] <= interval * 1.5;
      return (contiguous ? "L" : "M") + x + " " + y;
    })
    .join(" ");
  const selected = active == null ? null : points[active];
  const title =
    label +
    " · " +
    points.length +
    " intervals · min " +
    format(low) +
    " · max " +
    format(peak);
  const reading = selected
    ? new Date(selected[0]).toISOString() +
      " · " +
      format(selected[1]) +
      " (" +
      selected[1] +
      " B/s)"
    : "";
  return (
    <Stack gap={0.75} mt={0.75}>
      <Stack
        direction="row"
        justifyContent="space-between"
        flexWrap="wrap"
        columnGap={0.5}
      >
        <Typography variant="caption" color="text.secondary">
          Min {format(low)}
        </Typography>
        <Typography variant="caption" color="text.secondary">
          Max {format(peak)}
        </Typography>
      </Stack>
      <Tooltip
        title={reading}
        open={!!selected}
        placement="top"
        disableInteractive
      >
        <Box
          role="img"
          aria-label={
            title + ". Use left and right arrows to inspect samples. " + reading
          }
          tabIndex={0}
          onFocus={() => setActive(points.length - 1)}
          onBlur={() => setActive(null)}
          onPointerLeave={() => setActive(null)}
          onPointerMove={(event) => {
            const { left, width } = event.currentTarget.getBoundingClientRect();
            const time = start + (span * (event.clientX - left)) / width;
            const nearest = points.reduce(
              (best, [t], index) =>
                Math.abs(t - time) < Math.abs(points[best][0] - time)
                  ? index
                  : best,
              0,
            );
            setActive(
              Math.abs(points[nearest][0] - time) <= interval / 2
                ? nearest
                : null,
            );
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") setActive(null);
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            event.preventDefault();
            const index = (active ?? 0) + (event.key === "ArrowLeft" ? -1 : 1);
            setActive(Math.max(0, Math.min(points.length - 1, index)));
          }}
          sx={{
            position: "relative",
            height: "clamp(84px, 9cqi, 132px)",
            color: "primary.main",
            cursor: "crosshair",
            mx: 0.5,
          }}
        >
          <Box
            component="svg"
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            width="100%"
            height="100%"
            sx={{ display: "block", overflow: "visible" }}
          >
            <Box
              component="path"
              d="M0 0H100 M0 50H100 M0 100H100"
              sx={{ color: "divider", stroke: "currentColor" }}
              vectorEffect="non-scaling-stroke"
            />
            <path
              d={path}
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              vectorEffect="non-scaling-stroke"
            />
          </Box>
          {coords.map(({ x, y }, index) => (
            <Box
              component="span"
              key={points[index][0]}
              sx={{
                position: "absolute",
                borderRadius: "50%",
                bgcolor: "currentColor",
                transform: "translate(-50%,-50%)",
                pointerEvents: "none",
              }}
              style={{
                left: x + "%",
                top: y + "%",
                width: active === index ? 9 : 5,
                height: active === index ? 9 : 5,
              }}
            />
          ))}
        </Box>
      </Tooltip>
      <Stack direction="row" justifyContent="space-between">
        {[clock(start), "UTC", clock(context.to)].map((text, index) => (
          <Typography key={index} variant="caption" color="text.secondary">
            {text}
          </Typography>
        ))}
      </Stack>
    </Stack>
  );
}
