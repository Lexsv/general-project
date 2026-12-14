import definitions from "./active-providers.json" with { type: "json" };

/** Product authorization, shared by UI, orchestration and credential boundaries. */
export const activeProviders = Object.freeze(definitions);
export type ActiveProviderId = keyof typeof activeProviders;
export const activeProviderIds = Object.freeze(Object.keys(activeProviders) as ActiveProviderId[]);
export function isActiveProvider(id: unknown): id is ActiveProviderId {
  return typeof id === "string" && Object.hasOwn(activeProviders, id);
}
export const activeProviderEndpoints = Object.freeze(Object.fromEntries(
  activeProviderIds.map(id => [id, activeProviders[id].endpoint]),
) as Record<ActiveProviderId, string>);

export type CredentialProviderId = Exclude<ActiveProviderId,'ollama'>;
export const requiresProviderKey = (id: string) => !isActiveProvider(id) || activeProviders[id].requiresApiKey;
export const credentialProviderIds = activeProviderIds.filter(requiresProviderKey) as CredentialProviderId[];
export const isCredentialProvider = (id:unknown):id is CredentialProviderId => isActiveProvider(id) && requiresProviderKey(id);
export const credentialProviderEndpoints = Object.freeze(Object.fromEntries(credentialProviderIds.map(id=>[id,activeProviders[id].endpoint])) as Record<CredentialProviderId,string>);

/** Local inference has no provider billing rate; preserve legacy/custom pricing behavior. */
export const providerSupportsPricing = (id: unknown): boolean => !isActiveProvider(id) || activeProviders[id].supportsPricing;
