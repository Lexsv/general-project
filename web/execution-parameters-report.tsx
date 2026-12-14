import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Typography,
} from "@mui/material";
import ExpandMore from "@mui/icons-material/ExpandMore";
import type { ExecutionParameters } from "../shared/execution-parameters";
import { ExecutionTable } from "./knowledge-execution-table";
import { resultHeadingStyle } from "./result-metadata";
export function ExecutionParametersReport({
  parameters,
}: {
  parameters?: ExecutionParameters;
}) {
  return (
    <Accordion
      disableGutters
      elevation={0}
      defaultExpanded={false}
      sx={{ minWidth: 0 }}
    >
      <AccordionSummary expandIcon={<ExpandMore />}>
        <Typography variant="subtitle2" sx={resultHeadingStyle}>
          API Parameters
        </Typography>
      </AccordionSummary>
      <AccordionDetails sx={{ px: 0, py: 0.5 }}>
        {parameters === undefined ? (
          <Typography variant="body2">Parameters not recorded</Typography>
        ) : Object.keys(parameters).length === 0 ? (
          <Typography variant="body2">No API parameters sent.</Typography>
        ) : (
          <ExecutionTable
            title="Executed API parameters"
            hideTitle
            labelHeading="Parameter"
            labelWidth="30%"
            compact
            monospace
            rows={Object.entries(parameters).map(([label, value]) => ({
              label,
              value:
                typeof value === "string"
                  ? value
                  : JSON.stringify(value, null, 2),
            }))}
          />
        )}
      </AccordionDetails>
    </Accordion>
  );
}
