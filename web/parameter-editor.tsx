import type { ReactNode } from "react";
import { centeredTable } from "./table-alignment";
import {
  Alert,
  Button,
  Checkbox,
  IconButton,
  InputBase,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
} from "@mui/material";
import { alpha } from "@mui/material/styles";
import Add from "@mui/icons-material/Add";
import Close from "@mui/icons-material/Close";
import {
  newParameter,
  validateParameters,
  type ApiParameter,
} from "../shared/api-parameters";

export function ParameterEditor({
  parameters,
  onChange,
  renderValue,
  renderKey,
  rowName,
  canEnable,
  addControl,
  label = "API Parameters",
  maxRows,
  validate = validateParameters,
}: {
  parameters: ApiParameter[];
  onChange: (parameters: ApiParameter[]) => void;
  renderValue?: (
    row: ApiParameter,
    update: (change: Partial<ApiParameter>) => void,
  ) => ReactNode;
  renderKey?: (row: ApiParameter, update: (change: Partial<ApiParameter>) => void) => ReactNode;
  rowName?: (row: ApiParameter) => string;
  canEnable?: (row: ApiParameter) => boolean;
  addControl?: ReactNode;
  label?: string;
  maxRows?: number;
  validate?: (rows: ApiParameter[]) => string | undefined;
}) {
  return (
    <>
      <TableContainer
        sx={{
          mt: 1,
          overflowX: "auto",
          border: "1px solid",
          borderColor: (theme) => alpha(theme.palette.primary.main, 0.22),
          borderRadius: 1.5,
        }}
      >
        <Table
          size="small"
          sx={{
            minWidth: renderKey ? 245 : 480,
            tableLayout: "fixed",
            "& th, & td": {
              borderColor: (theme) => alpha(theme.palette.primary.main, 0.18),
            },
            "& th:not(:last-child), & td:not(:last-child)": {
              borderRight: "1px solid",
              borderRightColor: (theme) =>
                alpha(theme.palette.primary.main, 0.18),
            },
            "& tbody tr:last-child td": { borderBottom: 0 },
            "& tbody td": { padding: 0, verticalAlign: "middle" },
            ...centeredTable,
            "& thead th": {
              py: 0.75,
              px: 1,
              fontWeight: 700,
              fontSize: "0.75rem",
              color: "primary.dark",
              backgroundColor: (theme) =>
                alpha(theme.palette.primary.main, 0.1),
            },
          }}
          aria-label={label}
        >
          <colgroup>
            <col style={{ width: renderKey ? 42 : 56 }} />
            <col style={{ width: "34%" }} />
            <col />
            <col style={{ width: 68 }} />
          </colgroup>
          <TableHead>
            <TableRow>
              <TableCell align="center">USE</TableCell>
              <TableCell>KEY</TableCell>
              <TableCell>VALUE</TableCell>
              <TableCell align="center" sx={{ whiteSpace: "nowrap" }}>DELETE</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {parameters.map((row, index) => {
              const name = rowName?.(row) ?? `parameter ${index + 1}`;
              const update = (change: Partial<ApiParameter>) =>
                onChange(
                  parameters.map((item, i) =>
                    i === index ? { ...item, ...change } : item,
                  ),
                );
              return (
                <TableRow key={row.id}>
                  <TableCell align="center">
                    <Checkbox
                      size="small"
                      checked={row.enabled}
                      disabled={!row.enabled && canEnable?.(row) === false}
                      onChange={(event) =>
                        update({ enabled: event.target.checked })
                      }
                      inputProps={{
                        "aria-label": `Enable ${name}`,
                      }}
                    />
                  </TableCell>
                  <TableCell>
                    {renderKey ? renderKey(row, update) : <InputBase
                      fullWidth
                      sx={{
                        px: 1.25,
                        py: 0.75,
                        "&.Mui-focused": {
                          outline: "2px solid",
                          outlineColor: "primary.dark",
                          outlineOffset: -2,
                          borderRadius: 0.5,
                        },
                        "& input": { minWidth: 0 },
                      }}
                      value={row.key}
                      onChange={(event) => update({ key: event.target.value })}
                      inputProps={{
                        "aria-label": `Parameter ${index + 1} key`,
                      }}
                    />}
                  </TableCell>
                  <TableCell>
                    {renderValue ? (
                      renderValue(row, update)
                    ) : (
                      <InputBase
                        fullWidth
                        multiline
                        minRows={1}
                        maxRows={5}
                        sx={{
                          px: 1.25,
                          py: 0.75,
                          "&.Mui-focused": {
                            outline: "2px solid",
                            outlineColor: "primary.dark",
                            outlineOffset: -2,
                            borderRadius: 0.5,
                          },
                          "& textarea": {
                            overflowWrap: "anywhere",
                            wordBreak: "break-word",
                            overflowX: "hidden",
                          },
                        }}
                        value={row.value}
                        onChange={(event) =>
                          update({ value: event.target.value })
                        }
                        inputProps={{
                          "aria-label": `Parameter ${index + 1} value`,
                        }}
                      />
                    )}
                  </TableCell>
                  <TableCell align="center" sx={{ px: 0.5 }}>
                    <IconButton
                      size="small"
                      aria-label={`Delete ${name}`}
                      onClick={() =>
                        onChange(parameters.filter((_, i) => i !== index))
                      }
                    >
                      <Close fontSize="small" />
                    </IconButton>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </TableContainer>
      {validate(parameters) && (
        <Alert severity="error" sx={{ mt: 1 }}>
          {validate(parameters)}
        </Alert>
      )}
      {addControl ?? <Button
        disabled={maxRows !== undefined && parameters.length >= maxRows}
        startIcon={<Add />}
        onClick={() => onChange([...parameters, newParameter()])}
      >
        Add parameter
      </Button>}
    </>
  );
}
