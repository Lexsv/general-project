import { useState, useSyncExternalStore, type ReactNode } from "react";
import { Autocomplete, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, InputBase, Link, MenuItem, Select, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, Typography } from "@mui/material";
import Add from "@mui/icons-material/Add";
import { isProtectedModelParameter, maxModelParameterRows, maxModelParameterValueLength, modelParameterKeyPattern, newParameter, type ApiParameter } from "../shared/api-parameters";
import { modelParameterDefinitions, modelParameterDocumentation, modelParameterRowsProblem, type ParameterDefinition } from "../shared/model-parameters";
import type { Settings } from "../shared/models";
import { ParameterEditor } from "./parameter-editor";
import type { ProviderRegistry } from "../shared/provider-registry";

type ParameterSettings = Pick<Settings, "model" | "provider" | "parameters" | "reasoning"> &
  Partial<Pick<Settings, "maxTokens">>;

const cellInputFocus = {
  outline: "2px solid",
  outlineColor: "primary.main",
  outlineOffset: -2,
  borderRadius: 0.5,
};

function allowedValues(definition: ParameterDefinition) {
  if (definition.type === "string-array") return "JSON array of 1–8 nonempty strings";
  if (definition.type !== "number") return definition.choices.join(", ");
  const { min, max, modelRangeUnknown, modelMaximum } = definition;
  const number = (n: number) => n.toLocaleString("en-US");
  const range = min === undefined
    ? (max === undefined ? undefined : `At most ${number(max)}`)
    : (max === undefined ? `At least ${number(min)}` : `${number(min)} to ${number(max)}`);
  if (!range) return "Provider-defined";
  if (modelMaximum !== undefined) return `${range} accepted · Model maximum: ${number(modelMaximum)}`;
  return modelRangeUnknown ? `${range} in the app · Model range unknown` : range;
}

export function ModelParametersEditor<T extends ParameterSettings>({
  registry, settings, model = settings.model, onChange, embedding = false, editingTemplate = false, label = "Model parameters",
}: {
  registry: ProviderRegistry;
  settings: T;
  model?: string;
  embedding?: boolean;
  editingTemplate?: boolean;
  onChange?: (settings: T) => void;
  label?: string;
}) {
  const [newRowId, focusNewRow] = useState<string>();
  const [duplicate, setDuplicate] = useState<{ id: string; key: string }>();
  useSyncExternalStore(registry.subscribe, registry.getSnapshot, registry.getSnapshot);
  const provider = registry.get(settings.provider ?? "");
  const embeddingOnly = embedding ||
    (provider?.embeddingCatalog?.().includes(model) && !registry.modelOptionsFor(provider.id).includes(model));
  const definitions = embeddingOnly ? [] : modelParameterDefinitions(provider, model);
  const rows = [...(settings.parameters ?? [])];
  if (provider?.id === "openai" && settings.parameters === undefined && settings.maxTokens !== undefined) {
    rows.push({ id: "max_output_tokens", key: "max_output_tokens", value: String(settings.maxTokens), enabled: true });
  }
  const separateReasoning = settings.reasoning && !rows.some(row => row.key === "reasoning_effort")
    ? settings.reasoning : undefined;
  if (separateReasoning) {
    rows.push({ id: "reasoning_effort", key: "reasoning_effort", value: separateReasoning, enabled: true });
  }
  const displayKey = (key: string) => definitions.find(option => option.key === key)?.wireKey ?? key;
  const labelFor = (row: ApiParameter) => displayKey(row.key) || "new parameter";
  const keyIssue = (row: ApiParameter) => {
    if (!row.key) return;
    if (!modelParameterKeyPattern.test(row.key)) return "Use lowercase letters, digits, and underscores.";
    if (isProtectedModelParameter(row.key)) return "This field is managed by the application.";
    if (!definitions.some(option => option.key === row.key)) return "This parameter is unavailable for the selected model.";
  };
  const change = (parameters: ApiParameter[]) => onChange?.({
    ...settings, ...(separateReasoning && { reasoning: undefined }), parameters,
  });
  const template = !editingTemplate && provider ? registry.templatesFor(provider.id)[model] : undefined;
  const templateProblem = template && modelParameterRowsProblem(definitions, template);
  const docs = modelParameterDocumentation(provider?.id, embeddingOnly);
  const applicationDefault = (definition: ParameterDefinition) => {
    if (settings.maxTokens !== undefined && definition.key === "max_output_tokens" &&
      (provider?.id !== "openai" || settings.parameters === undefined)) return String(settings.maxTokens);
    return definition.applicationDefault;
  };
  return <Stack spacing={1} sx={{ minWidth: 0 }}>
    <Box component="details" sx={{ border: 1, borderColor: "divider", borderRadius: 1.5, px: 1.5, py: 1 }}>
      <Box component="summary" sx={{ cursor: "pointer" }}>
        <Typography component="span" variant="subtitle2">Available Parameters</Typography>
        {docs && <Link href={docs.href} target="_blank" rel="noreferrer" variant="caption"
          onClick={event => event.stopPropagation()} sx={{ ml: 1.5 }}>{docs.label}</Link>}
      </Box>
      {definitions.length ? (
        <TableContainer sx={{ mt: 1 }}>
          <Table size="small" aria-label="Available Parameters" sx={{ tableLayout: "fixed", "& th, & td": { px: 0.75, overflowWrap: "anywhere" } }}>
            <TableHead>
              <TableRow>
                {["Parameter", "Type", "Default", "Required", "Description"].map(column =>
                  <TableCell key={column} scope="col">{column}</TableCell>)}
              </TableRow>
            </TableHead>
            <TableBody>
              {[...definitions].sort((a, b) => Number(!!b.required) - Number(!!a.required)).map(definition => {
                const appDefault = applicationDefault(definition);
                const defaultDetails = [
                  `Model: ${definition.modelDefault ?? "Unknown"}`,
                  definition.providerDefault !== undefined && `Published provider default: ${definition.providerDefault}`,
                  appDefault !== undefined && `Application: ${appDefault}`,
                ].filter(Boolean).join(" · ");
                return <TableRow key={definition.key} sx={{ "& > *": { verticalAlign: "top" } }}>
                  <TableCell component="th" scope="row" title={allowedValues(definition)}>
                    <code>{definition.wireKey ?? definition.key}</code>
                  </TableCell>
                  <TableCell>
                    {definition.type === "number" ? (definition.integer ? "Integer" : "Number") :
                      definition.type === "boolean" ? "Boolean" : definition.type === "string-array" ? "String array" : "Enum"}
                  </TableCell>
                  <TableCell title={defaultDetails}>
                    {definition.modelDefault ?? definition.providerDefault ?? "—"}
                  </TableCell>
                  <TableCell>{definition.required ? "Required" : "Optional"}</TableCell>
                  <TableCell>
                    <Link href={definition.documentation} target="_blank" rel="noreferrer">{definition.description}</Link>
                  </TableCell>
                </TableRow>;
              })}
            </TableBody>
          </Table>
        </TableContainer>
      ) : (
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
          {model ? "No parameter overrides are available for this model." : "Select a model to see its available parameters."}
        </Typography>
      )}
    </Box>
    {onChange && !embeddingOnly && <ParameterEditor
    label={label}
    parameters={rows}
    onChange={change}
    rowName={labelFor}
    canEnable={row => !!row.key && !keyIssue(row)}
    renderKey={(row, update) => {
      const options = definitions.filter(option => !rows.some(other => other.id !== row.id && other.key === option.key));
      const editKey = (input: string, select = false) => {
        const definition = definitions.find(option => (option.wireKey ?? option.key) === input || option.key === input);
        const key = definition?.key ?? input;
        if (key && rows.some(other => other.id !== row.id && other.key === key)) {
          setDuplicate({ id: row.id, key: input });
          return;
        }
        setDuplicate(undefined);
        const suggestion = definition && (applicationDefault(definition) ?? definition.modelDefault ?? definition.providerDefault);
        const value = select && !row.value && suggestion &&
          !modelParameterRowsProblem(definitions, [{ ...row, key, value: suggestion, enabled: true }])
            ? suggestion : row.value;
        update({ key, value: key ? value : "", enabled: key === row.key && row.enabled });
      };
      const error = duplicate?.id === row.id ? `Duplicate parameter: ${duplicate.key}.` : keyIssue(row);
      return <Autocomplete
        freeSolo disableClearable forcePopupIcon={false} fullWidth size="small" clearOnBlur={false} autoHighlight
        options={options.map(option => option.wireKey ?? option.key)}
        value={displayKey(row.key)}
        inputValue={displayKey(row.key)}
        onChange={(_event, value) => editKey(value ?? "", true)}
        onInputChange={(_event, value, reason) => { if (reason === "input") editKey(value); }}
        renderInput={params => <TextField {...params} variant="standard" autoFocus={newRowId === row.id}
          placeholder="Parameter key" error={!!error} helperText={error}
          InputProps={{ ...params.InputProps, disableUnderline: true }}
          inputProps={{...params.inputProps, "aria-label": `Parameter key for ${labelFor(row)}`, maxLength: 64}}
          sx={{ px: 0.75, "& .MuiInputBase-root.Mui-focused": cellInputFocus,
            "& .MuiFormHelperText-root": { mx: 0, my: 0.5, overflowWrap: "anywhere" } }} />}
      />;
    }}
    renderValue={(row, update) => {
      const definition = definitions.find(option => option.key === row.key);
      if (!definition || definition.type === "string-array") return <InputBase
        fullWidth disabled={!row.key} value={row.value} sx={{ px: 0.75, "&.Mui-focused": cellInputFocus }} placeholder={definition ? '["stop"]' : "Value"}
        inputProps={{ "aria-label": `Value for ${labelFor(row)}`, maxLength: maxModelParameterValueLength }}
        onChange={event => update({ value: event.target.value })} />;
      if (definition.type === "number") return <InputBase
        fullWidth type="number" value={row.value} sx={{ px: 1, "&.Mui-focused": cellInputFocus }}
        inputProps={{ "aria-label": labelFor(row), min: definition.min, max: definition.max, step: definition.integer ? 1 : "any" }}
        onChange={event => update({ value: event.target.value })} />;
      return <Select
        fullWidth variant="standard" disableUnderline value={row.value} sx={{ px: 1, "&.Mui-focused": cellInputFocus }}
        SelectDisplayProps={{ "aria-label": labelFor(row) }}
        onChange={event => update({ value: event.target.value })}>
        {!definition.choices.includes(row.value) && <MenuItem value={row.value} disabled>{row.value || "Unspecified"}</MenuItem>}
        {definition.choices.map(value => <MenuItem key={value} value={value}>
          {definition.type === "boolean" ? (value === "true" ? "Enabled" : "Disabled") : value}
        </MenuItem>)}
      </Select>;
    }}
    validate={() => modelParameterRowsProblem(definitions, rows, separateReasoning ? undefined : settings.reasoning)}
    addControl={<>
      {!!template?.length && <Button disabled={!!templateProblem}
        onClick={() => change(structuredClone(template))}>Use provider template</Button>}
      <Button startIcon={<Add />} disabled={!model || rows.length >= maxModelParameterRows} onClick={() => {
        const row = newParameter();
        focusNewRow(row.id);
        change([...rows, row]);
      }}>Add parameter</Button>
    </>}
    />}
  </Stack>;
}

export function ModelSettingsDialog({ open, onClose, title, id, children }: {
  open: boolean;
  onClose: () => void;
  title: string;
  id: string;
  children: ReactNode;
}) {
  return <Dialog open={open} onClose={onClose} aria-labelledby={id + "-title"}
    fullWidth maxWidth="md" scroll="paper"
    slotProps={{ paper: { id, sx: { m: { xs: 1, sm: 3 }, width: { xs: "calc(100% - 16px)", sm: "calc(100% - 48px)" } } } }}>
    <DialogTitle id={id + "-title"}>{title}</DialogTitle>
    <DialogContent dividers sx={{ px: { xs: 1.25, sm: 3 } }}>{children}</DialogContent>
    <DialogActions><Button onClick={onClose}>Done</Button></DialogActions>
  </Dialog>;
}
