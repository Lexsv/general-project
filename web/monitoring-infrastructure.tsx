import { stableCapacity, memoryCapacity } from "../shared/monitoring";
import {
  Alert,
  Box,
  Card,
  Chip,
  CircularProgress,
  Stack,
  Typography,
} from "@mui/material";
import { Trend } from "./monitoring-trend";
import type { EventDetails } from "../shared/monitoring";

type Context = EventDetails["infrastructure"];
const unavailable = "Unavailable";
const utc = (value: number) => new Date(value).toISOString();
const number = (n: number) =>
  n.toLocaleString(
    undefined,
    n < 1 ? { maximumSignificantDigits: 3 } : { maximumFractionDigits: 2 },
  );
function bytes(n: number, rate = false) {
  const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
  let index = rate ? 0 : 2;
  while (index < units.length - 1 && n >= 1024 ** (index + 1)) index++;
  return number(n / 1024 ** index) + " " + units[index] + (rate ? "/s" : "");
}
const percentage = (n: number) => number(n * 100) + "%";

const throughput = (value: number) => bytes(value, true);
const card = { p: 1.25, minWidth: 0, fontVariantNumeric: "tabular-nums" };

function Resource({
  label,
  value,
  note,
  scope,
  ratio,
}: {
  label: string;
  value: string | null;
  note: string;
  scope: string;
  ratio: number | null;
}) {
  return (
    <Stack
      component={Card}
      variant="outlined"
      sx={{ ...card, alignItems: "center", textAlign: "center" }}
    >
      <Typography component="dt" variant="subtitle2" fontWeight={700}>
        {label}
      </Typography>
      <Stack component="dd" sx={{ m: 0, alignItems: "center", flex: 1 }}>
        {ratio != null ? (
          <Box sx={{ display: "grid", placeItems: "center", my: 0.75 }}>
            <CircularProgress
              variant="determinate"
              enableTrackSlot
              size={96}
              thickness={3.5}
              value={Math.min(100, ratio * 100)}
              aria-label={label}
              aria-valuetext={percentage(ratio)}
              sx={{
                gridArea: "1 / 1",
                "& .MuiCircularProgress-track": {
                  color: "divider",
                  stroke: "currentColor",
                  opacity: 1,
                },
              }}
            />
            <Typography
              component="span"
              variant="h6"
              sx={{ gridArea: "1 / 1" }}
            >
              {percentage(ratio)}
            </Typography>
          </Box>
        ) : (
          <Stack sx={{ flex: 1, justifyContent: "center", my: 1 }}>
            <Typography variant="h5" component="span">
              {value ?? unavailable}
            </Typography>
            <Typography variant="body2" color="text.secondary">
              {note}
            </Typography>
          </Stack>
        )}
        {ratio != null && (
          <Typography variant="body2" fontWeight={600}>
            {value}
            {note && " · " + note}
          </Typography>
        )}
        <Typography variant="caption" color="text.secondary">
          {scope}
        </Typography>
      </Stack>
    </Stack>
  );
}

function Count({
  label,
  value,
  note,
  window,
}: {
  label: string;
  value: number | string | null;
  note: string;
  window: string;
}) {
  return (
    <Card variant="outlined" sx={card}>
      <Stack
        direction="row"
        flexWrap="wrap"
        alignItems="center"
        justifyContent="space-between"
        columnGap={1}
      >
        <Typography component="dt" variant="subtitle2" fontWeight={700}>
          {label}
        </Typography>
        <Typography variant="caption" color="text.secondary">
          {window}
        </Typography>
      </Stack>
      <Stack component="dd" sx={{ m: 0 }}>
        <Typography component="span" variant={value == null ? "body2" : "h6"}>
          {value ?? unavailable}
        </Typography>
        <Typography variant="caption" color="text.secondary">
          {note}
        </Typography>
      </Stack>
    </Card>
  );
}

const directions = {
  readBps: "Disk read",
  writeBps: "Disk write",
  receivedBps: "Network in",
  sentBps: "Network out",
} as const;

function Measurements({ context: i }: { context: Context }) {
  const v = i.values;
  const cpu = stableCapacity(
    v,
    v.cpuCapacity,
    v.cpuMinimum,
    v.cpuCapacitySamples,
  );
  const memory = memoryCapacity(v);
  const disk = stableCapacity(
    v,
    v.diskTotalBytes,
    v.diskMinimum,
    v.diskSamples,
  );
  const expected = i.expectedSamples;
  const observed = v.readinessSamples;
  const ready =
    v.readySamples != null && observed != null && observed > 0
      ? v.readySamples / observed
      : null;
  const coverage =
    expected && v.samples != null && v.samples <= expected
      ? v.samples / expected
      : null;
  const seconds = (i.to - i.from) / 1000;
  const window =
    seconds % 60 === 0 ? seconds / 60 + " min" : number(seconds) + " s";
  const grid = {
    m: 0,
    display: "grid",
    gap: 1,
    gridTemplateColumns: "minmax(0,1fr)",
    "@container (min-width: 30rem)": {
      gridTemplateColumns: "repeat(2,minmax(0,1fr))",
    },
    "@container (min-width: 58rem)": {
      gridTemplateColumns: "repeat(4,minmax(0,1fr))",
    },
  };
  return (
    <>
      <Box component="dl" sx={grid}>
        <Resource
          label="Average CPU"
          scope="Backend container"
          value={v.cpuCores == null ? null : number(v.cpuCores) + " cores"}
          ratio={cpu && v.cpuCores != null ? v.cpuCores / cpu : null}
          note={cpu ? number(cpu) + " cores available" : "Limit unavailable"}
        />
        <Resource
          label="Peak memory"
          scope="Backend container"
          value={v.memoryBytes == null ? null : bytes(v.memoryBytes)}
          ratio={
            memory && v.memoryBytes != null ? v.memoryBytes / memory : null
          }
          note={memory ? bytes(memory) + " limit" : "Limit unavailable"}
        />
        <Resource
          label="Peak filesystem usage"
          scope="/app/data filesystem"
          value={v.diskUsedBytes == null ? null : bytes(v.diskUsedBytes)}
          ratio={
            disk && v.diskUsedBytes != null ? v.diskUsedBytes / disk : null
          }
          note={disk ? bytes(disk) + " total" : "Limit unavailable"}
        />
        <Resource
          label="Backend readiness"
          value={
            ready == null
              ? null
              : v.readySamples + " of " + observed + " ready samples"
          }
          note={ready == null ? "No readiness readings" : ""}
          scope={
            expected && observed != null && observed <= expected
              ? percentage(observed / expected) + " coverage"
              : "Coverage unknown"
          }
          ratio={ready}
        />
      </Box>
      <Box component="dl" sx={grid}>
        {(Object.keys(directions) as (keyof typeof directions)[]).map((key) => {
          const points = i.history?.series[key];
          const scope =
            key === "readBps" || key === "writeBps"
              ? "Backend container"
              : "Backend + frontend network";
          return (
            <Card variant="outlined" key={key} sx={card}>
              <Typography component="dt" variant="subtitle2" fontWeight={700}>
                {directions[key]} · average
              </Typography>
              <Stack component="dd" sx={{ m: 0 }}>
                <Typography component="span" variant="h6">
                  {v[key] == null ? unavailable : throughput(v[key])}
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  {scope}
                </Typography>
                {points?.length ? (
                  <Trend
                    points={points}
                    context={i}
                    label={directions[key]}
                    format={throughput}
                  />
                ) : (
                  <Typography variant="body2" color="text.secondary" mt={1}>
                    History unavailable
                  </Typography>
                )}
              </Stack>
            </Card>
          );
        })}
      </Box>
      <Box
        component="dl"
        sx={{
          ...grid,
          "@container (min-width: 30rem)": {
            gridTemplateColumns:
              "repeat(auto-fit, minmax(min(100%, 14rem),1fr))",
          },
          "@container (min-width: 58rem)": {
            gridTemplateColumns: "repeat(3,minmax(0,1fr))",
          },
        }}
      >
        <Count
          label="Process restarts"
          value={v.restarts}
          window={window}
          note="Observed backend start changes"
        />
        <Count
          label="OOM kills"
          value={i.history?.oomKills ?? null}
          window={window}
          note={
            i.history?.oomKills == null
              ? "No reliable container counter delta"
              : "Backend container · observed increase"
          }
        />
        <Count
          label="Scrape observations"
          window={window}
          value={
            v.samples == null
              ? null
              : expected
                ? v.samples + " / " + expected
                : v.samples
          }
          note={
            (coverage != null
              ? percentage(coverage) + " coverage"
              : "Coverage unknown") +
            (v.successfulScrapes == null
              ? ""
              : " · " + v.successfulScrapes + " successful")
          }
        />
      </Box>
    </>
  );
}

export function InfrastructureContext({
  context: i,
}: {
  context: EventDetails["infrastructure"];
}) {
  return (
    <Stack gap={0.75}>
      <Stack direction="row" alignItems="center" gap={1} flexWrap="wrap">
        <Typography variant="subtitle1" fontWeight={700}>
          Infrastructure Context
        </Typography>
        <Chip
          size="small"
          variant="outlined"
          label={i.state}
          sx={{ textTransform: "capitalize" }}
        />
        <Typography variant="caption" color="text.secondary">
          {i.service ? (
            <>
              {i.service} · {utc(i.from)} – {utc(i.to)} · {i.sampleSeconds}s
              sampling
            </>
          ) : (
            "No verified service match for this event."
          )}
        </Typography>
      </Stack>
      {i.state === "partial" && (
        <Alert severity="warning" sx={{ py: 0 }}>
          Only part of the window or metric set was observed.
        </Alert>
      )}
      {["partial", "available"].includes(i.state) && (
        <Measurements context={i} />
      )}
      {i.history && i.history.from > i.from && (
        <Typography variant="caption" color="text.secondary">
          Charts cover the final 30 minutes of this window.
        </Typography>
      )}
    </Stack>
  );
}
