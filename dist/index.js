// src/index.ts
import { defineTool } from "@deepseek-ai/dsh-tools";
import { snapshotJsonValue } from "@deepseek-ai/dsh-util-values";
import { apply as registerEditor, inject as editorServices } from "../src/adapters/dsh.js";
import { createWorkflowSkillProvider } from "../src/adapters/dsh-skills.mjs";

// src/catalog.ts
var MAX_AGE = 3e4;
var Catalog = class {
  source;
  directory;
  expires = 0;
  groups = /* @__PURE__ */ new Map();
  details = /* @__PURE__ */ new Map();
  lifetime = new AbortController();
  constructor(source) {
    this.source = source;
  }
  invalidate() {
    this.expires = 0;
    this.groups.clear();
    this.details.clear();
  }
  dispose() {
    this.lifetime.abort();
    this.invalidate();
  }
  current() {
    this.lifetime.signal.throwIfAborted();
    const source = this.source();
    if (!source) throw new Error("DSH model service unavailable");
    const now = Date.now();
    if (this.directory !== source || now >= this.expires) {
      this.invalidate();
      this.directory = source;
      this.expires = now + MAX_AGE;
    }
    return source;
  }
  group(source, id, known) {
    const cached = this.groups.get(id);
    if (cached) return cached;
    const provider = known ?? source.listProviders().find((p) => p.id === id);
    if (!provider) throw new Error(`Unknown provider ${id}`);
    const pending = source.listModels(id).then((rows) => ({ provider, models: new Map(rows.map((row) => [row.id, row])) }));
    this.groups.set(id, pending);
    pending.catch(() => {
      if (this.groups.get(id) === pending) this.groups.delete(id);
    });
    return pending;
  }
  model(provider, model) {
    const source = this.current();
    const key = JSON.stringify([provider, model]);
    const cached = this.details.get(key);
    if (cached) return cached;
    const pending = this.group(source, provider).then(async (group) => {
      const item = group.models.get(model);
      if (!item) throw new Error(`Unavailable model ${provider}/${model}`);
      const info = await source.resolveModelInfo(provider, model, this.lifetime.signal);
      return {
        provider,
        providerName: group.provider.name,
        model,
        modelName: info.name || item.name,
        efforts: info.reasoning?.efforts.map(({ id, name: name2, description }) => ({ id, name: name2, description })) ?? [],
        defaultEffort: info.reasoning?.defaultEffort
      };
    });
    this.details.set(key, pending);
    pending.catch(() => {
      if (this.details.get(key) === pending) this.details.delete(key);
    });
    return pending;
  }
  async validate(route) {
    const model = await this.model(route.provider, route.model);
    if (route.reasoningEffort && !model.efforts.some((e) => e.id === route.reasoningEffort)) {
      throw new Error(`Unsupported reasoning effort ${route.reasoningEffort} for ${route.provider}/${route.model}`);
    }
  }
  async validateChanges(next, current) {
    const existing = new Set(current.roles.flatMap((r) => r.routes.map((route) => JSON.stringify(route))));
    for (const role of next.roles) {
      for (const route of role.routes) {
        const key = JSON.stringify(route);
        if (existing.has(key)) continue;
        await this.validate(route);
        existing.add(key);
      }
    }
  }
  async options() {
    const source = this.current();
    const warnings = [];
    const groups = await Promise.all(source.listProviders().map(async (p) => {
      try {
        return await this.group(source, p.id, p);
      } catch (error) {
        warnings.push(`${p.name}: ${String(error)}`);
      }
    }));
    const rows = groups.flatMap((g) => g ? Array.from(g.models.keys(), (id) => [g.provider.id, id]) : []);
    const ordered = [];
    let cursor = 0;
    const collect = async () => {
      while (cursor < rows.length) {
        const i = cursor++;
        const [provider, model] = rows[i];
        try {
          ordered[i] = await this.model(provider, model);
        } catch (error) {
          warnings.push(`${provider}/${model}: ${String(error)}`);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(8, rows.length) }, collect));
    return { models: ordered.filter((row) => !!row), warnings };
  }
};

// src/home.ts
import { homedir } from "node:os";
import { join, resolve } from "node:path";
function resolveDshHome(env = process.env) {
  const fromEnv = env.DSH_HOME?.trim();
  if (fromEnv) return resolve(fromEnv);
  return join(homedir(), ".dsh");
}

// src/model.ts
var PLUGIN_ID = "dsh-playbook";
var SETTINGS = "/plugins/agent-router/settings";
var OPTIONS = "/plugins/agent-router/options";
function newSkillBindings(next, previous) {
  const saved = new Map(previous?.roles.map((role) => [role.id, role.skills]));
  return next.roles.flatMap((role, index) => role.skills.filter((name2) => !saved.get(role.id)?.includes(name2)).map((name2) => ({ index, name: name2 })));
}
var LIMITS = { roles: 128, routes: 16, skills: 16, name: 80, description: 500, instructions: 8e3 };
var ROLE_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
var SKILL_NAME = /^(?=.{1,128}$)[a-z0-9]+(?:-[a-z0-9]+)*$/;

// src/plugin-config.ts
var Config = {
  "~standard": {
    version: 1,
    vendor: PLUGIN_ID,
    validate(value) {
      if (value === void 0 || value === null) {
        return { value: { spawnProvider: "spawn" } };
      }
      if (typeof value !== "object" || Array.isArray(value)) {
        return { issues: [{ message: "config must be an object" }] };
      }
      const spawnProvider = value.spawnProvider;
      if (spawnProvider !== void 0 && (typeof spawnProvider !== "string" || spawnProvider.length === 0)) {
        return { issues: [{ message: "spawnProvider must be a non-empty string" }] };
      }
      const { agentPreset, allowedAgentPresets } = value;
      if (agentPreset !== void 0 && (typeof agentPreset !== "string" || !agentPreset.trim() || agentPreset !== agentPreset.trim())) {
        return { issues: [{ message: "agentPreset must be a non-empty preset id" }] };
      }
      if (allowedAgentPresets !== void 0 && (!Array.isArray(allowedAgentPresets) || allowedAgentPresets.length === 0 || allowedAgentPresets.some((id) => typeof id !== "string" || !id.trim() || id !== id.trim()) || new Set(allowedAgentPresets).size !== allowedAgentPresets.length)) {
        return { issues: [{ message: "allowedAgentPresets must be a non-empty list of unique preset ids" }] };
      }
      if (agentPreset !== void 0 && allowedAgentPresets !== void 0 && !allowedAgentPresets.includes(agentPreset)) {
        return { issues: [{ message: "allowedAgentPresets must include agentPreset" }] };
      }
      return { value: { spawnProvider: spawnProvider ?? "spawn", ...agentPreset === void 0 ? {} : { agentPreset }, ...allowedAgentPresets === void 0 ? {} : { allowedAgentPresets } } };
    }
  }
};

// src/store.ts
import { createHash } from "node:crypto";
import { mkdir, readFile, stat } from "node:fs/promises";
import { dirname, join as join2 } from "node:path";
import { withFileLock, writeFileAtomic } from "@deepseek-ai/dsh-atomic-write";
var FILE = "agent-router.json";
var LEGACY_FILE = "pstack-dsh.json";
var defaults = [
  { id: "explorer", name: "\u4EE3\u7801\u8C03\u67E5", description: "\u8FFD\u8E2A\u7CFB\u7EDF\u804C\u8D23\u3001\u8FD0\u884C\u65F6\u8C03\u7528\u94FE\u4E0E\u5DF2\u6709\u8BC1\u636E\u3002", instructions: "\u53EA\u8BFB\u8C03\u67E5\u3002\u6807\u6CE8\u4EE3\u7801\u4F4D\u7F6E\u548C\u672A\u9A8C\u8BC1\u7684\u63A8\u65AD\uFF0C\u672A\u7ECF\u6388\u6743\u4E0D\u7F16\u8F91\u3001\u4E0D\u7F16\u8BD1\u3002", skills: [], routes: [] },
  { id: "developer", name: "\u529F\u80FD\u5F00\u53D1", description: "\u5B9E\u73B0\u529F\u80FD\u5E76\u4ECE\u4F7F\u7528\u8005\u7684\u89D2\u5EA6\u9A8C\u8BC1\u7ED3\u679C\u3002", instructions: "", skills: [], routes: [] },
  { id: "reviewer", name: "\u72EC\u7ACB\u8BC4\u5BA1", description: "\u72EC\u7ACB\u6838\u5BF9\u53D8\u66F4\u3001\u56DE\u5F52\u98CE\u9669\u548C\u9A8C\u6536\u8BC1\u636E\u3002", instructions: "\u53EA\u8BFB\u5BA1\u67E5\uFF0C\u6309\u5F71\u54CD\u5217\u51FA\u5DF2\u6838\u5B9E\u7684\u95EE\u9898\u548C\u590D\u73B0\u6761\u4EF6\u3002", skills: [], routes: [] },
  { id: "designer", name: "\u754C\u9762\u8BBE\u8BA1", description: "\u8BC4\u4F30\u754C\u9762\u3001\u64CD\u4F5C\u8DEF\u5F84\u548C\u89C6\u89C9\u53CD\u9988\u3002", instructions: "", skills: [], routes: [] },
  { id: "performance", name: "\u6027\u80FD\u5206\u6790", description: "\u6838\u5B9E\u6027\u80FD\u6837\u672C\u3001\u5BF9\u7167\u6761\u4EF6\u548C\u74F6\u9888\u3002", instructions: "", skills: [], routes: [] },
  { id: "ue-develop", name: "UE4.27 \u5F00\u53D1", description: "\u84DD\u56FE\u3001UMG\u3001\u8D44\u4EA7\u548C\u8FD0\u884C\u65F6\u9A8C\u8BC1\u3002", instructions: "\u660E\u786E\u6388\u6743\u8303\u56F4\uFF0C\u540C\u4E00\u7F16\u8F91\u5668\u53EA\u5B89\u6392\u4E00\u4E2A\u5199\u5165\u8005\u3002", skills: ["ue427-develop"], routes: [] },
  { id: "ue-diagnose", name: "UE4.27 \u8BCA\u65AD", description: "\u6392\u67E5\u8FD0\u884C\u6545\u969C\u4E0E\u5E27\u8017\u5F02\u5E38\uFF0C\u6838\u9A8C\u6027\u80FD\u8BC1\u636E\u3002", instructions: "\u4F18\u5148\u5206\u6790\u5DF2\u6709\u65E5\u5FD7\u548C\u79BB\u7EBF\u8BC1\u636E\u3002", skills: ["ue427-diagnose"], routes: [] },
  { id: "researcher", name: "\u8D44\u6599\u6574\u7406", description: "\u4ECE\u591A\u4EFD\u6750\u6599\u4E2D\u63D0\u53D6\u6709\u51FA\u5904\u7684\u7ED3\u8BBA\u548C\u5F85\u6838\u5B9E\u7684\u95EE\u9898\u3002", instructions: "\u56F4\u7ED5\u5F53\u524D\u95EE\u9898\u6574\u7406\u6750\u6599\u3002\u6807\u660E\u6BCF\u6761\u7ED3\u8BBA\u7684\u6765\u6E90\uFF0C\u5206\u5F00\u5217\u51FA\u76F8\u4E92\u77DB\u76FE\u548C\u7F3A\u5C11\u4F9D\u636E\u7684\u5185\u5BB9\u3002", skills: [], routes: [] }
];
var ConflictError = class extends Error {
  constructor() {
    super("Configuration changed since it was read");
    this.name = "ConflictError";
  }
};
function object(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function hasKeys(value, allowed) {
  return Object.keys(value).every((key) => allowed.includes(key));
}
function text(value, label, max, allowEmpty = false) {
  if (typeof value !== "string" || value.length > max || !allowEmpty && value.trim().length === 0) throw new TypeError(`Invalid ${label}`);
  return value;
}
function parseRoute(value) {
  if (!object(value) || !hasKeys(value, ["provider", "model", "reasoningEffort"])) throw new TypeError("Invalid route");
  const route = { provider: text(value.provider, "provider", 128), model: text(value.model, "model", 256) };
  if (value.reasoningEffort !== void 0) route.reasoningEffort = text(value.reasoningEffort, "reasoningEffort", 128);
  return route;
}
function parseDocument(value) {
  if (!object(value) || !hasKeys(value, ["version", "roles"]) || value.version !== 2 || !Array.isArray(value.roles) || value.roles.length > LIMITS.roles) throw new TypeError("Invalid configuration document");
  const ids = /* @__PURE__ */ new Set();
  const roles = value.roles.map((item) => {
    if (!object(item) || !hasKeys(item, ["id", "name", "description", "instructions", "skills", "routes"])) throw new TypeError("Invalid role");
    const id = text(item.id, "role id", 64);
    if (!ROLE_ID.test(id) || ids.has(id)) throw new TypeError(`Invalid or duplicate role id: ${id}`);
    ids.add(id);
    if (!Array.isArray(item.skills) || item.skills.length > LIMITS.skills || item.skills.some((skill) => typeof skill !== "string" || !SKILL_NAME.test(skill))) throw new TypeError(`Invalid skills for ${id}`);
    if (new Set(item.skills).size !== item.skills.length) throw new TypeError(`Duplicate skill for ${id}`);
    if (!Array.isArray(item.routes) || item.routes.length > LIMITS.routes) throw new TypeError(`Invalid routes for ${id}`);
    return { id, name: text(item.name, "role name", LIMITS.name), description: text(item.description, "role description", LIMITS.description, true), instructions: text(item.instructions, "role instructions", LIMITS.instructions, true), skills: [...item.skills], routes: item.routes.map(parseRoute) };
  });
  return { version: 2, roles };
}
function normalizedId(id) {
  const normalized = id.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  if (!ROLE_ID.test(normalized)) throw new TypeError(`Cannot normalize role id: ${id}`);
  return normalized;
}
var LEGACY_INHERIT = /* @__PURE__ */ new Set([true, false, void 0, "auto", "inherit-parent", "true", "false"]);
function parseLegacy(value) {
  if (!object(value) || !hasKeys(value, ["version", "roles"]) || value.version !== 1 || !object(value.roles)) throw new TypeError("Invalid legacy configuration");
  const seen = /* @__PURE__ */ new Set();
  const roles = Object.entries(value.roles).map(([oldId, raw]) => {
    if (!object(raw) || !hasKeys(raw, ["inherit", "routes"]) || !LEGACY_INHERIT.has(raw.inherit) || raw.routes !== void 0 && !Array.isArray(raw.routes)) throw new TypeError(`Invalid legacy role: ${oldId}`);
    const id = normalizedId(oldId);
    if (seen.has(id)) throw new TypeError(`Duplicate role after normalization: ${id}`);
    seen.add(id);
    const preset = defaults.find((role) => role.id === id);
    const inherit = raw.inherit === true || raw.inherit === "true" || raw.inherit === "inherit-parent" || raw.inherit === "auto";
    const routes = (raw.routes ?? []).map(parseRoute);
    return { id, name: preset?.name ?? oldId, description: preset?.description ?? "", instructions: "", skills: [], routes: inherit ? [] : routes };
  });
  if (roles.length > LIMITS.roles) throw new TypeError("Too many imported roles");
  for (const preset of defaults) {
    if (roles.length === LIMITS.roles) break;
    if (!seen.has(preset.id)) roles.push(preset);
  }
  return parseDocument({ version: 2, roles });
}
function revision(config, source) {
  return createHash("sha256").update(JSON.stringify({ source, config })).digest("hex");
}
async function fileVersion(path) {
  try {
    const { ino, mtimeNs, size } = await stat(path, { bigint: true });
    return `${ino}:${mtimeNs}:${size}`;
  } catch (error) {
    if (object(error) && error.code === "ENOENT") return void 0;
    throw error;
  }
}
var RoleStore = class {
  path;
  legacyPath;
  cached;
  pending = Promise.resolve();
  closed = false;
  constructor(home) {
    this.path = join2(home, FILE);
    this.legacyPath = join2(home, LEGACY_FILE);
  }
  async read(fresh = false) {
    if (this.closed) throw new Error("RoleStore is disposed");
    return structuredClone(await this.load(fresh));
  }
  async role(id) {
    if (this.closed) throw new Error("RoleStore is disposed");
    const snapshot = await this.load();
    const role = snapshot.config.roles.find((item) => item.id === id);
    return role === void 0 ? void 0 : { ...role, skills: [...role.skills], routes: role.routes.map((route) => ({ ...route })) };
  }
  async load(fresh = false) {
    const saved = await fileVersion(this.path);
    const legacy = saved ? void 0 : await fileVersion(this.legacyPath);
    const source = saved ? "saved" : legacy ? "imported" : "defaults";
    const key = `${source}:${saved ?? legacy ?? ""}`;
    if (!fresh && this.cached?.key === key) return this.cached.snapshot;
    let config;
    if (saved) config = parseDocument(JSON.parse(await readFile(this.path, "utf8")));
    else if (legacy) config = parseLegacy(JSON.parse(await readFile(this.legacyPath, "utf8")));
    else config = { version: 2, roles: defaults };
    const snapshot = { config, revision: revision(config, source), source };
    this.cached = { key, snapshot };
    return snapshot;
  }
  async save(document, expectedRevision, validate) {
    if (this.closed) throw new Error("RoleStore is disposed");
    const next = parseDocument(document);
    const operation = this.pending.then(async () => {
      if (validate) {
        const current = await this.load();
        if (current.revision !== expectedRevision) throw new ConflictError();
        await validate(structuredClone(next), structuredClone(current.config));
      }
      await mkdir(dirname(this.path), { recursive: true, mode: 448 });
      return withFileLock(this.path, async () => {
        if ((await this.load(true)).revision !== expectedRevision) throw new ConflictError();
        await writeFileAtomic(this.path, `${JSON.stringify(next, null, 2)}
`, { mode: 384, dirMode: 448 });
        const saved = { config: next, revision: revision(next, "saved"), source: "saved" };
        this.cached = void 0;
        return structuredClone(saved);
      });
    });
    this.pending = operation.catch(() => void 0);
    return operation;
  }
  async dispose() {
    this.closed = true;
    await this.pending;
  }
};

// src/workflows.ts
async function skillOptions(registry) {
  const summaries = await registry?.list() ?? [];
  return summaries.filter((s) => s.invocation.modelInvocable || s.invocation.userInvocable).map((s) => ({
    name: s.name,
    description: s.description,
    modelInvocable: s.invocation.modelInvocable
  }));
}
async function workflowPrompt(registry, role, lookup) {
  const skills = await registry.list(lookup);
  for (const name2 of role.skills) {
    const skill = skills.find((item) => item.name === name2);
    if (!skill?.invocation.modelInvocable) {
      throw new Error(`${role.id}: skill "${name2}" is missing or cannot be invoked by a model in this workspace`);
    }
  }
  return `Before acting, load these skills in order with the DSH skill tool: ${role.skills.join(", ")}. Follow their instructions within the assigned scope. If any skill is unavailable, stop and report it. A role grants no additional permissions. Stay within the user\u2019s authorization for edits, external actions, builds, deployments and Editor operations.`;
}

// src/http-trust.ts
function trustedRequest(req) {
  if (req.headers["sec-fetch-site"] === "cross-site") return false;
  const host = req.headers.host;
  if (host === void 0) return false;
  const origin = req.headers.origin;
  if (origin === void 0) return true;
  try {
    const originUrl = new URL(origin);
    if (originUrl.protocol !== "https:" && originUrl.protocol !== "http:") return false;
    return originUrl.host === new URL(`${originUrl.protocol}//${host}`).host;
  } catch {
    return false;
  }
}
var admissionErrors = { 401: "unauthorized", 403: "forbidden", 503: "service unavailable" };
function registerOwnerRoute(ctx, path, handle) {
  const webServer = ctx.webServer;
  if (webServer === void 0) return;
  ctx.effect(() => webServer.register({
    kind: "exact",
    path,
    handler(req, res, peer) {
      const admission = peer === void 0 ? ctx.connection.admit(req) : { peer };
      if ("rejection" in admission) {
        return json(res, admission.rejection, { error: admissionErrors[admission.rejection] });
      }
      if (admission.peer?.principal?.kind !== "owner" || !trustedRequest(req)) {
        return json(res, 403, { error: "forbidden" });
      }
      return handle(req, res);
    }
  }), `${PLUGIN_ID}: ${path}`);
}
function json(res, status, value) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff"
  });
  res.end(JSON.stringify(value));
}
async function readJson(req, maxBytes = 8 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw new Error("request body too large");
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

// src/settings.ts
async function options(catalog, registry) {
  const [models, skills] = await Promise.allSettled([catalog.options(), skillOptions(registry)]);
  const warnings = [models, skills].flatMap((r) => r.status === "rejected" ? [String(r.reason)] : []);
  return {
    models: models.status === "fulfilled" ? models.value.models : [],
    skills: skills.status === "fulfilled" ? skills.value : [],
    warnings: models.status === "fulfilled" ? [...models.value.warnings, ...warnings] : warnings
  };
}
function registerSettings(ctx, store, catalog) {
  registerOwnerRoute(ctx, OPTIONS, async (req, res) => {
    if (req.method !== "GET") return json(res, 405, { error: "GET required" });
    catalog.invalidate();
    json(res, 200, await options(catalog, ctx.get("skills")));
  });
  registerOwnerRoute(ctx, SETTINGS, (req, res) => settingsRequest(store, catalog, req, res, ctx.get("skills")));
}
async function settingsRequest(store, catalog, req, res, registry) {
  try {
    if (req.method === "GET") return json(res, 200, await store.read(true));
    if (req.method !== "PUT") return json(res, 405, { error: "GET or PUT required" });
    const body = await readJson(req);
    if (!body || typeof body !== "object" || !("revision" in body) || typeof body.revision !== "string" || !("config" in body)) {
      throw new TypeError("Expected config and revision");
    }
    const saved = await store.save(body.config, body.revision, async (next, current) => {
      await catalog.validateChanges(next, current);
      const added = newSkillBindings(next, current);
      if (!added.length || !registry) return;
      const manual = new Set((await registry.list()).filter((skill) => !skill.invocation.modelInvocable).map((skill) => skill.name));
      for (const { name: name2 } of added) {
        if (manual.has(name2)) throw new TypeError(`/${name2} is a manual command and cannot be assigned to a role`);
      }
    });
    json(res, 200, saved);
  } catch (error) {
    const status = error instanceof ConflictError ? 409 : req.method === "GET" ? 500 : 400;
    json(res, status, { error: error instanceof Error ? error.message : "Settings unavailable" });
  }
}

// src/tools.ts
import { ReasoningEffortId } from "@deepseek-ai/dsh-llm";
function required(value, field) {
  if (typeof value !== "string" || !value.trim()) throw new TypeError(`${field} is required`);
  return value.trim();
}
function listTool(host) {
  return {
    name: "role_list",
    description: "List the user\u2019s available roles, workflow skills and ordered model choices. Use a listed id when delegating a specific role.",
    parameters: {},
    async execute() {
      const { config } = await host.store.read();
      return config.roles.map(({ id, name: name2, description, skills, routes }) => ({ id, name: name2, description, skills, routes }));
    }
  };
}
async function waitFor(pending, signal) {
  const cancelled = Promise.withResolvers();
  const abort = () => cancelled.reject(signal.reason);
  if (signal.aborted) abort();
  else signal.addEventListener("abort", abort, { once: true });
  try {
    return await Promise.race([cancelled.promise, pending]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}
async function select(catalog, role, index, signal) {
  if (index !== void 0 && (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= role.routes.length)) {
    throw new RangeError(`Invalid route_index for ${role.id} (${role.routes.length} routes)`);
  }
  const errors = [];
  for (let i = index ?? 0; i < role.routes.length; i++) {
    signal.throwIfAborted();
    const route = role.routes[i];
    try {
      await waitFor(catalog.validate(route), signal);
      return { route, i };
    } catch (error) {
      signal.throwIfAborted();
      if (index !== void 0) throw error;
      errors.push(String(error));
    }
  }
  if (errors.length) throw new Error(`No available route for ${role.id}. ${errors.join(" / ")}`);
  return void 0;
}
function spawnTool(host) {
  return {
    name: "role_spawn",
    description: "Delegate one task to a configured role. Uses the first available model in order or inherits the parent when no routes exist. Does not retry started work. Use role_list for role IDs.",
    parameters: {
      role: { type: "string", required: true, description: "Exact configured role id." },
      description: { type: "string", required: true, description: "Short task label." },
      prompt: { type: "string", required: true, description: "Self-contained task, scope and completion criteria." },
      name: { type: "string", description: "Optional unique child name for Agent Teams." },
      route_index: { type: "number", description: "Optional zero-based route index. Pins one model, disabling fallback." },
      run_in_background: { type: "boolean", description: "Default true. Set false to wait for a one-shot result." },
      ...host.allowedAgentPresets && {
        agent_preset: { type: "string", enum: host.allowedAgentPresets, description: "Select an authorized DSH agent preset." }
      }
    },
    async execute(args, exec) {
      const agent = exec.agent;
      const runtime = host.subagents;
      if (!agent || !runtime) throw new Error("role_spawn needs a DSH agent and subagent service");
      const signal = exec.signal ?? new AbortController().signal;
      signal.throwIfAborted();
      const id = required(args.role, "role");
      const label = required(args.description, "description");
      const task = required(args.prompt, "prompt");
      const name2 = args.name === void 0 ? void 0 : required(args.name, "name");
      const preset = args.agent_preset === void 0 ? void 0 : required(args.agent_preset, "agent_preset");
      if (preset && !host.allowedAgentPresets?.includes(preset)) throw new Error("Agent preset is not allowed");
      const agentPreset = preset ?? host.agentPreset;
      const role = await host.store.role(id);
      if (!role) throw new Error(`Unknown role "${id}". Use role_list to view configured roles.`);
      const selected = await select(host.catalog, role, args.route_index, signal);
      const route = selected?.route;
      const agentOptions = route && {
        provider: route.provider,
        model: route.model,
        ...route.reasoningEffort && { reasoningEffort: ReasoningEffortId(route.reasoningEffort) }
      };
      let workflow = "";
      if (role.skills.length) {
        if (!host.workflows) throw new Error("Skill registry unavailable");
        workflow = await host.workflows(role, agent, signal);
      }
      const background = args.run_in_background !== false;
      signal.throwIfAborted();
      const activation = await runtime.startActivation({
        provider: host.spawnProvider ?? "spawn",
        parent: agent,
        label,
        signal,
        prompt: [{ type: "text", text: [`Role: ${role.name} (${role.id})`, role.description, role.instructions, workflow].filter(Boolean).join("\n\n") }, { type: "text", text: task }],
        delivery: background ? "parent" : "caller",
        ...name2 && { name: name2 },
        ...agentPreset && { agentPreset },
        ...agentOptions && { agentOptions }
      });
      const receipt = {
        subagentId: activation.childId,
        name: activation.name,
        role: id,
        skills: role.skills,
        ...agentPreset && { agentPreset },
        ...selected ? { routeIndex: selected.i, ...agentOptions } : { inherit: true }
      };
      if (background) return { kind: "activation", ...receipt };
      try {
        const result = await waitFor(activation.result, signal);
        return { kind: "foreground", ...receipt, output: result.output ?? null, stopReason: result.stopReason };
      } finally {
        await activation.dispose();
      }
    }
  };
}
function interruptTool(host) {
  return {
    name: "role_interrupt",
    description: "Stop one descendant\u2019s current turn using its name or session id.",
    parameters: { agent: { type: "string", required: true, description: "Name from list_agents or session id." } },
    async execute(args, exec) {
      const runtime = host.subagents;
      if (!exec.agent || !runtime) throw new Error("Subagent service unavailable");
      const target = await runtime.resolveName(exec.agent, required(args.agent, "agent"), exec.signal ?? new AbortController().signal);
      await runtime.interrupt(target, { kind: "ancestor", agent: exec.agent });
      return { interrupted: true, agent: target };
    }
  };
}

// src/index.ts
var name = PLUGIN_ID;
var inject = ["tools", "skills"];
function apply(ctx, config = {}) {
  const store = new RoleStore(resolveDshHome());
  const catalog = new Catalog(() => ctx.get("llm"));
  const host = {
    ...config,
    store,
    catalog,
    get subagents() {
      return ctx.get("subagents");
    },
    async workflows(role, agent, signal) {
      const directory = ctx.get("workingDirectory");
      const remote = directory?.host(agent.session);
      const cwd = remote ? remote.cwd : await directory?.ensure(agent, signal);
      return workflowPrompt(ctx.skills, role, { cwd, host: remote?.id, signal, scope: agent });
    }
  };
  ctx.on("llm/adapters-updated", () => catalog.invalidate());
  ctx.on("llm/models-updated", () => catalog.invalidate());
  ctx.effect(() => () => {
    catalog.dispose();
    return store.dispose();
  });
  for (const tool of [listTool(host), spawnTool(host), interruptTool(host)]) {
    ctx.tools.register(defineTool({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
      output: {
        schema: { type: "json" },
        render: (_args, value) => [{ type: "text", text: JSON.stringify(value) }]
      },
      async execute(args, exec) {
        const result = snapshotJsonValue(await tool.execute(args, exec));
        if (result === void 0) throw new TypeError(`Invalid output from ${tool.name}`);
        return result;
      }
    }));
  }
  ctx.inject(["webServer", "connection"], (web) => registerSettings(web, store, catalog));
  ctx.skills.registerProvider(createWorkflowSkillProvider);
  ctx.inject(editorServices, (editor) => {
    try {
      registerEditor(editor);
    } catch (error) {
      if (!(error instanceof Error) || error.name !== "ToolCompositionError" || !error.message.includes('"ue427_search"')) throw error;
      editor.logger.warn("Standalone UE4.27 tools are active. Disable the standalone bundle and reload to use the integrated tools.");
    }
  });
}
export {
  Config,
  apply,
  inject,
  name
};
