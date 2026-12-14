import type { ApiParameter } from "../shared/api-parameters";
import { isActiveProvider } from "../shared/active-providers";
import type { ManagerConversationState } from "../shared/manager-agent";
import type { ProviderRegistry } from "../shared/provider-registry";

export type SessionModelPair = {
  provider: string;
  model: string;
  notice?: string;
  parameters?: ApiParameter[];
};

/** Request insertion order is retained when later usage snapshots update a request. */
export function restoreSessionModelPair(
  state: ManagerConversationState,
  registry: ProviderRegistry,
  defaultModel: string,
): SessionModelPair {
  const last = state.requestMeters
    ?.filter((meter) => meter.sessionId === state.conversation.id && (meter.requestKind === undefined || meter.requestKind === "answer"))
    .at(-1) ?? state.requestMeters?.filter(meter => meter.sessionId === state.conversation.id).at(-1);
  if (!last) return { provider: "openai", model: defaultModel };
  if (
    isActiveProvider(last.provider) &&
    registry.modelOptionsFor(last.provider).includes(last.model)
  )
    return { provider: last.provider, model: last.model };
  return {
    provider: last.provider,
    model: last.model,
    notice: `Saved provider/model ${last.provider} · ${last.model} is unavailable. Restore its availability or explicitly select another provider/model before sending.`,
  };
}
