import {
  cloudGenerationFields,
  generationParameterPayload,
} from "./api-parameters.ts";
import type { Settings } from "./models";
export function savedPlaygroundRequest(
  provider: string,
  settings: Settings,
  instructions: string,
  input: string,
  schema?: object,
) {
  const parameters = generationParameterPayload(
    settings.parameters ?? [],
    settings.reasoning,
  );
  return provider === "openai"
    ? {
        model: settings.model,
        instructions,
        input,
        ...cloudGenerationFields(
          "responses",
          parameters,
          settings.parameters === undefined ? settings.maxTokens : undefined,
          true,
        ),
        ...(schema
          ? {
              text: {
                format: {
                  type: "json_schema",
                  name: "lab_output",
                  strict: true,
                  schema,
                },
              },
            }
          : {}),
      }
    : {
        model: settings.model,
        messages: [
          { role: "system", content: instructions },
          { role: "user", content: input },
        ],
        ...cloudGenerationFields("chat", parameters, settings.maxTokens, true),
        ...(schema
          ? {
              response_format: {
                type: "json_schema",
                json_schema: { name: "lab_output", strict: true, schema },
              },
            }
          : {}),
      };
}
