import { providerSupportsPricing } from "../shared/active-providers";
import { useState } from "react";
import {
  ModelCapabilitiesCell,
  CapabilitiesCardProvider,
} from "./model-capabilities-cell";
import {
  Box,
  IconButton,
  Chip,
  FormControl,
  MenuItem,
  Select,
  Stack,
  Tooltip,
  LinearProgress,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
} from "@mui/material";
import CheckCircle from "@mui/icons-material/CheckCircle";
import SettingsOutlined from "@mui/icons-material/SettingsOutlined";
import SwapVertOutlined from "@mui/icons-material/SwapVertOutlined";
import InfoOutlined from "@mui/icons-material/InfoOutlined";
import {
  tokenPricing,
  embeddingPricing,
  pricingSourceLabels,
} from "../shared/token-billing.ts";
import { DEFAULT_ENDPOINTS } from "../shared/provider-endpoints.ts";
import { resolvePrice } from "../shared/opencode-catalog";
import type { ProviderRegistry } from "../shared/provider-registry";

export type ModelView = "models" | "pricing" | "limits";

const priceColumns = {
  input: "Input",
  output: "Output",
  cacheRead: "Cache Read",
  cacheWrite: "Cache Write",
} as const;
const buckets = Object.keys(priceColumns) as (keyof typeof priceColumns)[];
type SortColumn = "id" | keyof typeof priceColumns | "source";
type Direction = "asc" | "desc";

function pricingRow(id: string, provider: string, registry: ProviderRegistry) {
  const embedding = embeddingPricing(provider, id);
  const endpoint = registry.endpointFor(provider);
  const discovered = registry.get(provider)?.limits?.(id)?.price;
  const rates = tokenPricing(provider, id, endpoint, 0, discovered);
  const catalog =
    provider === "opencode-console" && endpoint === DEFAULT_ENDPOINTS[provider]
      ? resolvePrice(id, discovered)
      : undefined;
  const apiRate =
    catalog && buckets.some((bucket) => catalog[bucket].source === "API");
  const catalogRate =
    catalog && buckets.some((bucket) => catalog[bucket].source === "Catalog");
  const source = rates
    ? pricingSourceLabels[rates.source]
    : apiRate
      ? pricingSourceLabels[
          catalogRate ? "opencode-mixed" : "opencode-discovery"
        ]
      : catalogRate
        ? pricingSourceLabels["opencode-catalog"]
        : undefined;
  return {
    id,
    source: embedding ? "OpenAI model page" : source,
    date: embedding?.asOf ?? rates?.asOf ?? catalog?.sourceDate,
    perMinute: catalog?.unit === "per minute",
    input:
      embedding?.inputPerMillion ??
      rates?.inputPerMillion ??
      catalog?.input.value,
    output: rates?.outputPerMillion ?? catalog?.output.value,
    cacheRead: rates?.cachedInputPerMillion ?? catalog?.cacheRead.value,
    cacheWrite: rates?.cacheWritePerMillion ?? catalog?.cacheWrite.value,
    longWrite: rates?.longCacheWritePerMillion,
  };
}

export function sortedPricingRows(
  ids: readonly string[],
  provider: string,
  registry: ProviderRegistry,
  column: SortColumn,
  direction: Direction,
) {
  return ids
    .map((id) => pricingRow(id, provider, registry))
    .sort((a, b) => {
      const left = a[column],
        right = b[column];
      if (left == null && right != null) return 1;
      if (left != null && right == null) return -1;
      const order =
        typeof left === "number" && typeof right === "number"
          ? left - right
          : String(left ?? "").localeCompare(String(right ?? ""), "en");
      return (
        (direction === "asc" ? order : -order) || a.id.localeCompare(b.id, "en")
      );
    });
}

export function ProviderModelTable({
  ids,
  provider,
  selectedModel,
  view,
  registry,
  onConfigure,
}: {
  ids: readonly string[];
  provider: string;
  selectedModel: string;
  view: ModelView;
  registry: ProviderRegistry;
  onConfigure: (model: string) => void;
}) {
  const [sort, setSort] = useState<{
    column: SortColumn;
    direction: Direction;
  }>({ column: "id", direction: "asc" });
  if (view === "pricing" && !providerSupportsPricing(provider)) return <Typography>Inference cost: N/A</Typography>;
  const uniqueIds = [...new Set(ids)];
  const pricingRows =
    view === "pricing"
      ? sortedPricingRows(
          uniqueIds,
          provider,
          registry,
          sort.column,
          sort.direction,
        )
      : [];
  const displayBuckets = ["input", "output", "cacheRead"] as const;
  const maxRate = (perMinute: boolean) =>
    Math.max(
      0,
      ...pricingRows
        .filter((row) => row.perMinute === perMinute)
        .flatMap((row) => displayBuckets.map((bucket) => row[bucket] ?? 0)),
    );
  if (!uniqueIds.length)
    return (
      <Typography color="text.secondary">
        {view === "models"
          ? "No models with supported execution profiles."
          : "No models are listed for this provider."}
      </Typography>
    );
  if (view === "pricing")
    return (
      <Box>
        <Stack
          direction="row"
          flexWrap="wrap"
          justifyContent="space-between"
          alignItems="center"
          gap={1}
          sx={{ mb: 1 }}
        >
          <Typography variant="body2">
            Pricing (USD / 1M tokens). Per-minute rates are labeled separately
            and use a separate scale.
          </Typography>
          <Stack direction="row" alignItems="center" gap={1}>
            <Typography variant="caption">Sort by</Typography>
            <FormControl size="small">
              <Select
                value={sort.column}
                aria-label="Sort pricing by"
                onChange={(e) =>
                  setSort((previous) => ({
                    ...previous,
                    column: e.target.value as SortColumn,
                  }))
                }
              >
                <MenuItem value="id">Model</MenuItem>
                <MenuItem value="input">Input price</MenuItem>
                <MenuItem value="output">Output price</MenuItem>
                <MenuItem value="cacheRead">Cache Read price</MenuItem>
              </Select>
            </FormControl>
            <Tooltip
              title={
                sort.direction === "asc"
                  ? "Ascending; switch to descending"
                  : "Descending; switch to ascending"
              }
            >
              <IconButton
                aria-label="Toggle pricing sort direction"
                onClick={() =>
                  setSort((previous) => ({
                    ...previous,
                    direction: previous.direction === "asc" ? "desc" : "asc",
                  }))
                }
              >
                <SwapVertOutlined />
              </IconButton>
            </Tooltip>
          </Stack>
        </Stack>
        <TableContainer
          tabIndex={0}
          role="region"
          aria-label="Scrollable provider prices"
        >
          <Table
            size="small"
            aria-label="Provider pricing"
            sx={{ minWidth: 450, "& th": { fontWeight: 700 } }}
          >
            <TableHead>
              <TableRow>
                <TableCell
                  sortDirection={sort.column === "id" ? sort.direction : false}
                >
                  Model
                </TableCell>
                <TableCell
                  sortDirection={sort.column !== "id" ? sort.direction : false}
                >
                  Price{" "}
                  <Typography
                    component="span"
                    variant="caption"
                    color="text.secondary"
                  >
                    · Input (blue) · Output (green) · Cache Read (gray)
                  </Typography>
                </TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {pricingRows.map((row) => {
                const metadata = `${row.source ?? "Pricing source unavailable"}${row.date ? ` · ${row.date}` : ""}${row.cacheWrite == null ? "" : ` · Cache write: $${row.cacheWrite}${row.perMinute ? " / min" : " / 1M tokens"}`}${row.longWrite == null ? "" : ` · Long cache write: $${row.longWrite} / 1M tokens`}`;
                return (
                  <TableRow key={row.id}>
                    <TableCell
                      component="th"
                      scope="row"
                      sx={{ overflowWrap: "anywhere", width: "32%" }}
                    >
                      {row.id}
                      <Tooltip title={metadata}>
                        <IconButton
                          size="small"
                          aria-label={`Pricing source for ${row.id}: ${metadata}`}
                        >
                          <InfoOutlined fontSize="inherit" />
                        </IconButton>
                      </Tooltip>
                    </TableCell>
                    <TableCell>
                      <Stack spacing={0.5}>
                        {displayBuckets.map((bucket, i) => {
                          const value = row[bucket],
                            maximum = maxRate(row.perMinute),
                            label = priceColumns[bucket],
                            colors = [
                              "primary.main",
                              "success.main",
                              "text.disabled",
                            ];
                          return (
                            <Stack
                              key={bucket}
                              direction="row"
                              gap={1}
                              alignItems="center"
                            >
                              <Typography
                                variant="caption"
                                sx={{ width: 78, flexShrink: 0 }}
                              >
                                {label}
                              </Typography>
                              {value == null ? (
                                <Box sx={{ flex: 1 }} />
                              ) : (
                                <LinearProgress
                                  variant="determinate"
                                  value={maximum ? (value / maximum) * 100 : 0}
                                  aria-label={`${row.id} ${bucket} price`}
                                  sx={{
                                    flex: 1,
                                    minWidth: 40,
                                    height: 6,
                                    borderRadius: 3,
                                    bgcolor: "action.hover",
                                    "& .MuiLinearProgress-bar": {
                                      bgcolor: colors[i],
                                    },
                                  }}
                                />
                              )}
                              <Typography
                                variant="body2"
                                sx={{
                                  width: 90,
                                  textAlign: "right",
                                  whiteSpace: "nowrap",
                                }}
                              >
                                {value == null
                                  ? "Unavailable"
                                  : row.perMinute
                                    ? `$${value} / min`
                                    : `$${value}`}
                              </Typography>
                            </Stack>
                          );
                        })}
                      </Stack>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </TableContainer>
      </Box>
    );
  return (
    <CapabilitiesCardProvider>
      <TableContainer
        tabIndex={0}
        role="region"
        aria-label="Scrollable provider models"
      >
        <Table
          size="small"
          aria-label={`Provider ${view}`}
          sx={{ minWidth: 450, "& th": { fontWeight: 700 } }}
        >
          <TableHead>
            <TableRow>
              <TableCell>Model</TableCell>
              {view === "models" ? (
                <>
                  <TableCell>Type</TableCell>
                  <TableCell
                    sx={{ width: provider === "opencode-console" ? 220 : 92 }}
                  >
                    Options
                  </TableCell>
                </>
              ) : (
                <>
                  <TableCell>Maximum output tokens</TableCell>
                  <TableCell>Reasoning levels</TableCell>
                </>
              )}
            </TableRow>
          </TableHead>
          <TableBody>
            {uniqueIds.map((id) => {
              const capabilities = registry.capabilitiesFor(provider, id),
                kinds = registry.modelKinds(provider, id);
              return (
                <TableRow key={id}>
                  <TableCell
                    component="th"
                    scope="row"
                    sx={{ overflowWrap: "anywhere" }}
                  >
                    {id}
                    {view === 'models' && <Typography variant="caption" color="text.secondary" display="block">{registry.catalogSource(provider,id)==='discovered'?'Discovered':registry.catalogSource(provider,id)==='cached'?'Cached · availability unverified':'Bundled profile · availability unverified'}</Typography>}
                  </TableCell>
                  {view === "models" ? (
                    <>
                      <TableCell>
                        {kinds.length
                          ? kinds.map((kind) => (
                              <Chip
                                key={kind}
                                size="small"
                                label={
                                  kind === "embedding"
                                    ? "Embedding"
                                    : kind === "conversational"
                                      ? "Conversational"
                                      : kind
                                }
                              />
                            ))
                          : "Unavailable"}
                      </TableCell>
                      <TableCell>
                        <Stack direction="row" alignItems="center" spacing={1}>
                          {provider === "opencode-console" && (
                            <ModelCapabilitiesCell
                              model={id}
                              features={registry
                                .get(provider)
                                ?.modelFeatures?.(id)}
                            />
                          )}
                          <Box
                            sx={{
                              display: "grid",
                              gridTemplateColumns: "28px 32px",
                              alignItems: "center",
                              justifyItems: "center",
                            }}
                          >
                            <Box
                              sx={{
                                gridColumn: 1,
                                gridRow: 1,
                                display: "flex",
                              }}
                            >
                              {selectedModel === id && (
                                <CheckCircle
                                  color="success"
                                  fontSize="small"
                                  titleAccess="Default model"
                                />
                              )}
                            </Box>
                            <IconButton
                              size="small"
                              sx={{ gridColumn: 2, gridRow: 1 }}
                              onClick={() => onConfigure(id)}
                              disabled={(provider === "openai" || provider === "ollama") && !capabilities}
                              aria-label={`Configure model ${id}`}
                            >
                              <SettingsOutlined fontSize="small" />
                            </IconButton>
                          </Box>
                        </Stack>
                      </TableCell>
                    </>
                  ) : (
                    <>
                      <TableCell>
                        {capabilities?.maxOutputTokens.toLocaleString(
                          "en-US",
                        ) ?? "Unavailable"}
                      </TableCell>
                      <TableCell>
                        {capabilities?.reasoningEfforts?.join(", ") ||
                          "Unavailable"}
                      </TableCell>
                    </>
                  )}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </TableContainer>
    </CapabilitiesCardProvider>
  );
}
