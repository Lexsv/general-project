import type { ReactNode } from "react";
import {
  Box,
  FormControlLabel,
  Radio,
  RadioGroup,
  Paper,
  Stack,
  Typography,
} from "@mui/material";
import { strategies, type Strategy } from "./knowledge-base-data";

export function KnowledgeCard({
  title,
  icon,
  aside,
  children,
}: {
  title: string;
  icon?: ReactNode;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Paper
      component="section"
      variant="outlined"
      sx={{ minWidth: 0, overflow: "hidden" }}
    >
      <Stack
        direction="row"
        alignItems="center"
        gap={1}
        sx={{ px: 2.5, py: 1.75, borderBottom: 1, borderColor: "divider" }}
      >
        {icon && (
          <Box sx={{ display: "flex", color: "primary.main" }}>{icon}</Box>
        )}
        <Typography variant="h6" component="h3" flex={1}>
          {title}
        </Typography>
        {aside}
      </Stack>
      <Box sx={{ p: { xs: 2, md: 2.5 }, minWidth: 0 }}>{children}</Box>
    </Paper>
  );
}
export function StrategyField<T extends Strategy | "Both strategies">({
  value,
  change,
  label = "Chunking strategy",
  disabled = false,
  includeAll = false,
}: {
  value: T;
  change: (strategy: T) => void;
  label?: string;
  disabled?: boolean;
  includeAll?: boolean;
}) {
  const options = includeAll ? ["Both strategies", ...strategies] : strategies;
  return (
    <RadioGroup
      aria-label={label}
      aria-disabled={disabled || undefined}
      value={value}
      onChange={(event) => change(event.target.value as T)}
    >
      {options.map((option) => (
        <FormControlLabel
          key={option}
          value={option}
          label={option === "Both strategies" ? "All" : option}
          control={<Radio />}
          disabled={disabled}
        />
      ))}
    </RadioGroup>
  );
}
