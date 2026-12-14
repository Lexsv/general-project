import {activeProviders, activeProviderIds, isActiveProvider} from "../shared/active-providers.ts";
export const week2ProviderOptions=activeProviderIds.map(id=>({id,label:activeProviders[id].label}));
export const isWeek2Provider = isActiveProvider;
export const unsupportedWeek2ProviderMessage = "Select OpenAI, OpenCode Console or Ollama in chat settings before sending.";
