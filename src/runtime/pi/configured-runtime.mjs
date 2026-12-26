import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";

import { PiAgentRuntime } from "./agent-runtime.mjs";
import { createPiAuthContext } from "./authentication.mjs";
import { readModelRoles } from "./model-roles.mjs";
import { isMoondogProvider } from "./moondog-model.mjs";
import { getPublicPiModelCatalog, PI_CATALOG_VERSION } from "./public-model-catalog.mjs";
import { createPersistentCredentialStore } from "./persistent-credential-store.mjs";
import { clampEffort, EFFORT_LEVELS, readPiRuntimeSelection } from "./runtime-settings.mjs";

export class OfflineAgentRuntime {
  constructor(reason = "model_not_configured", selection) {
    this.reason = reason;
    this.selection = selection;
  }

  publicStatus() {
    return {
      state: "offline",
      adapter: "pi_agent_core",
      pi_version: PI_CATALOG_VERSION,
      reason: this.reason,
      ...this.selection,
      session_persistence: "none",
      external_effects: "disabled",
    };
  }

  async prompt() {
    throw new Error(
      "Moondog's model runtime is offline. Choose a model or set MOONDOG_PROVIDER and MOONDOG_MODEL to enable free-text conversation.",
    );
  }

  abort() {}

  reset() {}

  restoreSession() {}
}

export async function createConfiguredRuntime(
  application,
  environment = process.env,
  {
    credentials,
    modelsFactory,
    // The terminal and the window build their agents here, so both name new conversations with the model.
    runtimeFactory = (configuration) => new PiAgentRuntime({ ...configuration, nameConversations: true }),
    selection,
    settingsReader = readPiRuntimeSelection,
    toolTrace = null,
  } = {},
) {
  const environmentSelectsModel =
    environment.MOONDOG_PROVIDER !== undefined ||
    environment.MOONDOG_MODEL !== undefined;
  const configuredSelection =
    selection !== undefined
      ? selection
      : environmentSelectsModel
        ? {
            provider: environment.MOONDOG_PROVIDER,
            model: environment.MOONDOG_MODEL,
            effort: environment.MOONDOG_EFFORT?.trim().toLowerCase() || undefined,
          }
        : await settingsReader(environment);
  const provider = configuredSelection?.provider?.trim().toLowerCase();
  const modelId = configuredSelection?.model?.trim();
  const effort = configuredSelection?.effort;

  if (!provider && !modelId) {
    return new OfflineAgentRuntime();
  }
  if (!provider || !modelId) {
    return new OfflineAgentRuntime("model_configuration_incomplete");
  }
  if (effort !== undefined && !EFFORT_LEVELS.includes(effort)) {
    return new OfflineAgentRuntime("effort_unknown", { provider, model: modelId });
  }

  const credentialStore =
    credentials ?? createPersistentCredentialStore(environment);
  const catalog = modelsFactory ? null : await getPublicPiModelCatalog(environment);
  const models = (modelsFactory ?? (options => catalog.createModels(options)))({
    credentials: credentialStore,
    authContext: createPiAuthContext(environment),
  });
  if (!models.getProvider(provider)) {
    return new OfflineAgentRuntime("provider_not_found_in_pi_catalog");
  }
  const model = models.getModel(provider, modelId);
  if (!model) {
    return new OfflineAgentRuntime("model_not_found_in_pi_catalog");
  }
  if (!(await models.checkAuth(provider))) {
    return new OfflineAgentRuntime("provider_authentication_required", {
      provider,
      model: modelId,
      ...(effort ? { effort } : {}),
    });
  }

  return runtimeFactory({
    application,
    models,
    model,
    provider,
    modelId,
    // Default to a quick reply on Moondog. Other providers keep Pi's default.
    effort,
    effortLevels: getSupportedThinkingLevels(model),
    thinkingLevel: effort ? clampEffort(model, effort) : isMoondogProvider(provider) ? "low" : undefined,
    ...(toolTrace ? { toolTrace } : {}),
    // Read at each message with images: the vision model from Settings, or null for the chat model.
    visionChoice: async () => (await readModelRoles(environment).catch(() => ({}))).vision ?? null,
  });
}
