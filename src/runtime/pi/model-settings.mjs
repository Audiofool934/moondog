import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";

import { wrapLoginError } from "../../surfaces/cli/auth-command.mjs";
import {
  createPiAuthContext,
  createPiAuthentication,
  supportedAuthProviderIds,
} from "./authentication.mjs";
import { isEndpointProvider, removeEndpoint, saveEndpoint } from "./custom-endpoints.mjs";
import { LEGACY_MODEL_ALIASES } from "./model-catalog.mjs";
import { changeModelList, MAX_MODELS, readConversationModels, readModelList, sameModel, writeConversationModel, writeModelList } from "./model-list.mjs";
import { isMoondogProvider, MOONDOG_MODEL, MOONDOG_PROVIDER, removeInvite, saveInvite } from "./moondog-model.mjs";
import { followChatModel, MODEL_ROLES, modelRole, readModelRoles, writeModelRole } from "./model-roles.mjs";
import { chatgptProviderId } from "./provider-registry.mjs";
import { createPersistentCredentialStore } from "./persistent-credential-store.mjs";
import { getPublicPiModelCatalog } from "./public-model-catalog.mjs";
import { clampEffort, readPiRuntimeSelection, writePiRuntimeSelection } from "./runtime-settings.mjs";

// The desktop window picks models and signs in through this service, as the
// terminal does with /model and /auth. It returns status shapes only: never a
// credential, a prompt answer or raw provider text.

// The providers every listener is offered up front, in this order: OpenAI by a ChatGPT subscription or
// an API key, then Anthropic, Google and xAI. Pi's other providers join them once a key for one is
// saved or in the environment. Until then, the ones that take a saved key (DeepSeek, Kimi, GLM,
// OpenRouter) are marked more, and the window keeps them folded under one row. Any other service is
// reached as an endpoint by address.
const FEATURED = ["openai", "anthropic", "google", "xai"];
// Whether a catalog model takes an input besides text, such as "image".
const takes = (model, input) => Boolean(input) && Array.isArray(model?.input) && model.input.includes(input);
// Moondog's own errors carry fixed text. Pi wraps them, and its own text may not be safe.
const moondogErrorNames = new Set(["MoondogCredentialStoreError", "MoondogRuntimeSettingsError"]);

function failure(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function moondogError(error) {
  for (let current = error; current; current = current.cause) {
    if (moondogErrorNames.has(current.name)) return failure(current.code, current.message);
  }
}

const aborted = () => new DOMException("The sign-in was cancelled.", "AbortError");

function signInKind(providerId) {
  if (isEndpointProvider(providerId)) return "endpoint";
  if (isMoondogProvider(providerId)) return "invite";
  return supportedAuthProviderIds.includes(providerId) ? "api_key" : "environment_only";
}

// Pi labels where a sign-in came from. Keep "saved" for Moondog's store, an
// environment variable's name, or "environment" for any other ambient source.
function signInSource(auth) {
  if (!auth) return null;
  if (auth.type === "oauth" || auth.source === "stored credential") return "saved";
  return /^[A-Z][A-Z0-9_]{0,63}$/u.test(auth.source ?? "") ? auth.source : "environment";
}

// Copy only the fields a window needs, so nothing else Pi adds can reach it.
function promptShape(prompt) {
  return {
    type: prompt.type,
    message: prompt.message,
    ...(prompt.placeholder ? { placeholder: prompt.placeholder } : {}),
    ...(prompt.type === "select" ? { options: prompt.options.map(({ id, label, description }) =>
      ({ id, label, ...(description ? { description } : {}) })) } : {}),
    // Pi aborts this signal when the browser callback wins over a pasted code.
    ...(prompt.signal ? { signal: prompt.signal } : {}),
  };
}

function eventShape(event) {
  switch (event?.type) {
    case "auth_url":
      return { type: event.type, url: event.url, ...(event.instructions ? { instructions: event.instructions } : {}) };
    case "device_code":
      return { type: event.type, userCode: event.userCode, verificationUri: event.verificationUri,
        ...(event.expiresInSeconds ? { expiresInSeconds: event.expiresInSeconds } : {}) };
    case "progress":
      return { type: event.type, message: event.message };
    case "info":
      return { type: event.type, message: event.message,
        ...(event.links?.length ? { links: event.links.map(({ url, label }) => ({ url, ...(label ? { label } : {}) })) } : {}) };
  }
}

export function createModelSettings({
  environment = process.env,
  catalog: givenCatalog,
  createAuthentication = createPiAuthentication,
} = {}) {
  const catalog = async () => givenCatalog ?? getPublicPiModelCatalog(environment);

  const current = async () => {
    try {
      return (await readPiRuntimeSelection(environment)) ?? null;
    } catch (error) {
      throw moondogError(error) ?? failure("runtime_settings_invalid", "Moondog could not read runtime settings.");
    }
  };

  const listed = (source) => source.providers().filter(provider => provider.modelCount > 0);
  const withAuth = (source) => source.createModels({
    credentials: createPersistentCredentialStore(environment),
    authContext: createPiAuthContext(environment),
  });

  const rows = async (source, providers) => {
    try {
      const models = withAuth(source);
      return await Promise.all(providers.map(async ({ id, name, modelCount }) => {
        // checkAuth reads only local state. It never refreshes OAuth or calls a provider.
        const auth = await models.checkAuth(id);
        const endpoint = source.endpoints?.find(entry => entry.id === id);
        // OpenAI takes a ChatGPT sign-in as well as a key; method says which one it has.
        return { id, name, modelCount, signIn: signInKind(id), signedIn: Boolean(auth), source: signInSource(auth),
          ...(id === chatgptProviderId ? { chatgpt: true } : {}), ...(auth ? { method: auth.type === "oauth" ? "oauth" : "api_key" } : {}),
          ...(endpoint ? { endpoint: { format: endpoint.format, baseUrl: endpoint.baseUrl, keySaved: Boolean(endpoint.key), models: [...endpoint.models] } } : {}) };
      }));
    } catch (error) {
      throw moondogError(error) ?? failure("auth_status_failed", "Moondog could not read its saved sign-ins.");
    }
  };

  const row = async (providerId) => {
    const source = await catalog();
    return (await rows(source, listed(source).filter(provider => provider.id === providerId)))[0];
  };

  // The models the window's menu offers: the saved list, or the default alone until the listener
  // changes it. The default is always among them.
  const menu = async (selection) => {
    let entries;
    try {
      entries = await readModelList(environment);
    } catch (error) {
      throw moondogError(error) ?? failure("model_list_invalid", "Moondog could not read its model list.");
    }
    entries ??= [];
    if (selection && !entries.some(entry => sameModel(entry, selection))) entries = [{ provider: selection.provider, model: selection.model }, ...entries];
    return entries;
  };

  // Changes the menu, as it is with the given default. change returns the same array to leave it alone.
  const changeMenu = (selection, change) => changeModelList(async () => {
    const entries = await menu(selection);
    const next = change(entries);
    if (next === entries) return;
    try {
      await writeModelList(next, environment);
    } catch (error) {
      throw moondogError(error) ?? failure("model_list_invalid", "Moondog could not save its model list.");
    }
  });
  const adding = (added) => (entries) => [...entries, ...added.filter(entry => !entries.some(kept => sameModel(kept, entry)))];
  // What comes with an endpoint or an invite code takes the room that is left, and never overfills it.
  const fitting = (added) => (entries) => adding(added)(entries).slice(0, MAX_MODELS);
  const removing = (test) => (entries) => entries.some(test) ? entries.filter(entry => !test(entry)) : entries;

  // The first model a listener adds becomes the default, so a new conversation has one to start on.
  // A saved default is never replaced, even one that can't answer now or can't be read.
  const adopt = async (selection) => {
    if ((await current().catch(() => undefined)) !== null) return false;
    try {
      await writePiRuntimeSelection(selection, environment);
      await followChatModel(selection, environment);
    } catch (error) {
      throw moondogError(error) ?? failure("runtime_settings_invalid", "Moondog could not save runtime settings.");
    }
    return true;
  };

  const assertSignInProvider = (providerId) => {
    if (!supportedAuthProviderIds.includes(providerId)) {
      throw failure("auth_provider_unsupported", "Moondog can't save a sign-in for this provider. Set its API key in the environment instead.");
    }
  };

  return {
    current,

    // Settings' providers: Moondog's own model first, then the featured ones in their order, then any other provider that has a key or
    // is in use, by name, then the listener's endpoints in the order they were added. Last, marked more: the rest that take a
    // saved key, by name, for the window's one folded row. A key saved for one moves it up among the others.
    async providers({ current: currentProvider } = {}) {
      currentProvider ??= (await current().catch(() => null))?.provider;
      const source = await catalog();
      const all = await rows(source, listed(source));
      const featured = FEATURED.map(id => all.find(provider => provider.id === id)).filter(Boolean);
      const own = all.filter(provider => provider.signIn === "invite");
      const rest = all.filter(provider => !FEATURED.includes(provider.id) && provider.signIn !== "endpoint" && provider.signIn !== "invite")
        .sort((left, right) => left.name.localeCompare(right.name));
      const shown = provider => provider.signedIn || provider.id === currentProvider;
      const others = rest.filter(shown);
      const more = rest.filter(provider => !shown(provider) && provider.signIn === "api_key").map(provider => ({ ...provider, more: true }));
      const endpoints = (source.endpoints ?? []).map(endpoint => all.find(provider => provider.id === endpoint.id)).filter(Boolean);
      return [...own, ...featured, ...others, ...endpoints, ...more];
    },

    // The menu's models, each with its provider's name and whether it can answer now, and the default
    // with the thinking level it asks for and the one its model gets.
    async list() {
      const selection = await current();
      const source = await catalog();
      const entries = await menu(selection);
      let models;
      try {
        models = withAuth(source);
      } catch (error) {
        throw moondogError(error) ?? failure("auth_status_failed", "Moondog could not read its saved sign-ins.");
      }
      const names = new Map(source.providers().map(provider => [provider.id, provider.name]));
      const ready = new Map();
      for (const provider of new Set(entries.map(entry => entry.provider))) {
        ready.set(provider, Boolean(await models.checkAuth(provider).catch(() => undefined)));
      }
      const thinks = model => Boolean(model) && getSupportedThinkingLevels(model).length > 1;
      const defaultModel = selection && models.getModel(selection.provider, selection.model);
      return {
        models: entries.map(entry => {
          const model = models.getModel(entry.provider, entry.model);
          return { provider: entry.provider, model: entry.model, name: model?.name ?? entry.model,
            providerName: names.get(entry.provider) ?? entry.provider, ready: Boolean(model) && ready.get(entry.provider) === true,
            reasoning: thinks(model), vision: takes(model, "image") };
        }),
        default: selection ? { provider: selection.provider, model: selection.model, effort: selection.effort ?? null,
          reasoning: thinks(defaultModel), thinking: selection.effort && defaultModel ? clampEffort(defaultModel, selection.effort) : null } : null,
      };
    },

    // What each model is for: the chat model from settings.json, then each other role's choice from
    // model-roles.json, null for auto. Vision on auto uses the chat model when it can see images.
    // web is the web research's services(), which knows the web services; Settings passes it in.
    async roles({ web = null } = {}) {
      const selection = await current();
      let saved;
      try {
        saved = await readModelRoles(environment);
      } catch (error) {
        throw moondogError(error) ?? failure("model_roles_invalid", "Moondog could not read its model roles.");
      }
      const source = await catalog();
      let models;
      try {
        models = withAuth(source);
      } catch (error) {
        throw moondogError(error) ?? failure("auth_status_failed", "Moondog could not read its saved sign-ins.");
      }
      const names = new Map(source.providers().map(provider => [provider.id, provider.name]));
      const describe = (choice) => {
        const model = models.getModel(choice.provider, choice.model);
        return { provider: choice.provider, model: choice.model, name: model?.name ?? choice.model,
          providerName: names.get(choice.provider) ?? choice.provider, known: Boolean(model), vision: takes(model, "image") };
      };
      const chat = selection ? describe(selection) : null;
      return MODEL_ROLES.map((role) => {
        const base = { id: role.id, kind: role.kind, state: role.state, ...(role.input ? { input: role.input } : {}) };
        if (role.id === "chat") return { ...base, choice: chat };
        if (role.id === "web_search") {
          return { ...base, choice: saved.web_search ?? null,
            ...(web ? { services: web.services, search: web.search?.provider ?? null, read: web.read?.provider ?? null } : {}) };
        }
        if (role.state !== "enabled") return { ...base, choice: null };
        // Hermes Agent's auxiliary vision on auto: the main model when it takes images, else none.
        return { ...base, choice: saved[role.id] ? describe(saved[role.id]) : null,
          auto: chat && takes(models.getModel(selection.provider, selection.model), role.input) ? chat : null };
      });
    },

    // Saves one role's choice; null puts it on auto. A model must be in the catalog and take the
    // input its role is for.
    async setRole(roleId, choice) {
      const role = modelRole(String(roleId ?? ""));
      if (!role || role.stored) throw failure("model_role_unknown", "Moondog has no such model role.");
      if (role.state !== "enabled") throw failure("model_role_unavailable", "That model role isn't available yet.");
      if (role.kind === "model" && choice) {
        const provider = String(choice.provider ?? "").trim().toLowerCase();
        const model = (await catalog()).createModels().getModel(provider, String(choice.model ?? "").trim());
        if (!model) throw failure("model_unknown", "Moondog doesn't know that model.");
        if (!takes(model, role.input)) throw failure("model_role_unsuitable", `That model can't take ${role.input} input.`);
      }
      try {
        return await writeModelRole(role.id, choice ?? null, environment);
      } catch (error) {
        throw moondogError(error) ?? failure("model_roles_invalid", "Moondog could not save its model roles.");
      }
    },

    // A new default chat model brings its roles with it: Moondog's own puts vision and web search on
    // auto, where both use Moondog's. Returns the roles it changed.
    async followChat(selection) {
      try {
        return await followChatModel(selection, environment);
      } catch (error) {
        throw moondogError(error) ?? failure("model_roles_invalid", "Moondog could not save its model roles.");
      }
    },

    // The model each conversation was given in the window's menu, and a change to one: null gives a
    // conversation back to the default.
    conversationModels: () => readConversationModels(environment),
    setConversationModel: (session, selection) => writeConversationModel(String(session), selection ?? null, environment),

    // Adds a model to the menu or takes it off. The default stays; with none yet, one added that can
    // answer becomes it.
    async setListed(provider, model, listed) {
      const selection = await current();
      const entry = { provider: String(provider ?? "").trim().toLowerCase(), model: String(model ?? "").trim() };
      if (!listed && sameModel(entry, selection)) return;
      await changeMenu(selection, listed ? adding([entry]) : removing(kept => sameModel(kept, entry)));
      if (!listed || selection) return;
      if (await withAuth(await catalog()).checkAuth(entry.provider).catch(() => undefined)) await adopt(entry);
    },

    // Puts the menu's models in the order given. A model the order leaves out keeps its place after
    // the ones it names, and a model the menu lacks is not added.
    async setOrder(order) {
      const named = (Array.isArray(order) ? order : [])
        .map(entry => ({ provider: String(entry?.provider ?? "").trim().toLowerCase(), model: String(entry?.model ?? "").trim() }));
      await changeMenu(await current(), (entries) => {
        const wanted = named.map(entry => entries.find(kept => sameModel(kept, entry))).filter(Boolean);
        return [...wanted, ...entries.filter(entry => !wanted.some(kept => sameModel(kept, entry)))];
      });
    },

    // A new endpoint whose model IDs were typed goes straight into the menu with them; listed ones
    // wait to be chosen, since an endpoint such as OpenRouter lists hundreds. With no default yet, the
    // first typed model becomes it, or the only listed one; defaultModel names it then.
    async saveEndpoint(input) {
      let saved;
      try {
        saved = await saveEndpoint(input, environment);
      } catch (error) {
        throw moondogError(error) ?? failure("endpoint_save_failed", "Moondog could not save that endpoint.");
      }
      if (!input?.id && saved.typedModels) {
        await changeMenu(await current(), fitting(saved.endpoint.models.map(model => ({ provider: saved.endpoint.id, model }))));
      }
      const { id, models } = saved.endpoint;
      const first = !input?.id && (saved.typedModels || models.length === 1) ? models[0] : undefined;
      const becameDefault = Boolean(first) && await adopt({ provider: id, model: first });
      await (await catalog()).readEndpoints?.();
      return { ...saved.endpoint, ...(becameDefault ? { defaultModel: first } : {}) };
    },

    // Saves an invite code for Moondog's own model once the gateway takes it, and puts the model in
    // the menu. It becomes the default when no model is chosen yet or the chosen one can't answer,
    // so a listener with only a code can talk at once. Returns { label, dailyTokens, usedToday,
    // becameDefault }, never the code. As the default, it brings its vision and web search along.
    async saveInvite(value) {
      let allowance;
      try {
        allowance = await saveInvite(value, environment);
      } catch (error) {
        throw moondogError(error) ?? failure("invite_save_failed", "Moondog could not save that invite code.");
      }
      const source = await catalog();
      await source.readEndpoints?.();
      const own = { provider: MOONDOG_PROVIDER, model: MOONDOG_MODEL };
      const selection = await current().catch(() => null);
      const answers = Boolean(selection) && Boolean(await withAuth(source).checkAuth(selection.provider).catch(() => undefined));
      const becameDefault = !answers;
      try {
        if (becameDefault) {
          await writePiRuntimeSelection(own, environment);
          await followChatModel(own, environment);
        }
      } catch (error) {
        throw moondogError(error) ?? failure("runtime_settings_invalid", "Moondog could not save runtime settings.");
      }
      await changeMenu(becameDefault ? own : selection, fitting([own]));
      return { ...allowance, becameDefault };
    },

    // Forgets the invite code. A default on Moondog's model stays saved, and asks for another model
    // until one is chosen.
    async removeInvite() {
      try {
        await removeInvite(environment);
      } catch (error) {
        throw moondogError(error) ?? failure("invite_remove_failed", "Moondog could not remove the invite code.");
      }
      const selection = await current().catch(() => null);
      await changeMenu(null, removing(entry => entry.provider === MOONDOG_PROVIDER && !sameModel(entry, selection)));
      await (await catalog()).readEndpoints?.();
    },

    // Removes an endpoint, its key and its models from the menu. A default on it stays saved, and asks
    // for another model until one is chosen.
    async removeEndpoint(id) {
      try {
        await removeEndpoint(id, environment);
      } catch (error) {
        throw moondogError(error) ?? failure("endpoint_remove_failed", "Moondog could not remove that endpoint.");
      }
      const selection = await current();
      await changeMenu(null, removing(entry => entry.provider === id && !sameModel(entry, selection)));
      await (await catalog()).readEndpoints?.();
    },

    async models(providerId, { force = false, signal } = {}) {
      const source = await catalog();
      if (!listed(source).some(provider => provider.id === providerId)) {
        throw failure("model_provider_unknown", "Moondog doesn't know that model provider.");
      }
      let refresh;
      try {
        // Public pi.dev metadata, without credentials. A failure keeps the retained list.
        [refresh] = await source.refresh({ provider: providerId, force, signal });
      } catch {
        if (signal?.aborted) throw signal.reason;
        refresh = { provider: providerId, state: "failed" };
      }
      const full = source.createModels();
      return {
        provider: providerId,
        refresh,
        models: source.models(providerId).filter(({ id }) => !LEGACY_MODEL_ALIASES.includes(id)).map(({ id, name, contextWindow, reasoning, catalogNote }) => {
          const model = full.getModel(providerId, id);
          return { id, name, ...(contextWindow ? { contextWindow } : {}), reasoning, vision: takes(model, "image"),
            effortLevels: model ? getSupportedThinkingLevels(model) : [],
            ...(catalogNote ? { retained: true } : {}) };
        }),
      };
    },

    // method "oauth" signs in to OpenAI with ChatGPT; anything else asks for a key.
    async signIn(providerId, interaction, { method } = {}) {
      assertSignInProvider(providerId);
      if (typeof interaction?.prompt !== "function" || typeof interaction.notify !== "function") {
        throw failure("auth_interaction_invalid", "Sign-in needs a way to ask and to show progress.");
      }
      const { signal } = interaction;
      try {
        const authentication = await createAuthentication({ environment });
        await authentication.login(providerId, {
          ...(signal ? { signal } : {}),
          async prompt(prompt) {
            const answer = await interaction.prompt(promptShape(prompt));
            if (typeof answer !== "string") throw aborted();
            // A pasted key often ends in a newline, and the store refuses whitespace.
            return prompt.type === "secret" ? answer.trim() : answer;
          },
          notify(event) {
            const shape = eventShape(event);
            if (!shape) return;
            try { interaction.notify(shape); } catch { /* A closed window cannot stop the sign-in. */ }
          },
        }, { method: method === "oauth" ? "oauth" : "api_key" });
      } catch (error) {
        const safe = wrapLoginError(signal?.aborted ? aborted() : moondogError(error) ?? error, providerId);
        throw failure(safe.code, safe.message);
      }
      return row(providerId);
    },

    // Removes only Moondog's saved sign-in. An environment key stays in effect.
    async signOut(providerId) {
      assertSignInProvider(providerId);
      try {
        await (await createAuthentication({ environment })).logout(providerId);
      } catch (error) {
        throw moondogError(error) ?? failure("auth_logout_failed", "Moondog could not remove that saved sign-in.");
      }
      return row(providerId);
    },
  };
}
