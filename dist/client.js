window.__ModuleLoader__.load({
	id: "dsh-playbook",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name2 in all)
    __defProp(target, name2, { get: all[name2], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/client/index.tsx
var index_exports = {};
__export(index_exports, {
  apply: () => apply,
  inject: () => inject,
  name: () => name
});
module.exports = __toCommonJS(index_exports);

// src/model.ts
var PLUGIN_ID = "dsh-playbook";
var SETTINGS = "/plugins/agent-router/settings";
var OPTIONS = "/plugins/agent-router/options";
function newSkillBindings(next, previous) {
  const saved = new Map(previous?.roles.map((role2) => [role2.id, role2.skills]));
  return next.roles.flatMap((role2, index) => role2.skills.filter((name2) => !saved.get(role2.id)?.includes(name2)).map((name2) => ({ index, name: name2 })));
}
var LIMITS = { roles: 128, routes: 16, skills: 16, name: 80, description: 500, instructions: 8e3 };
var ROLE_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
var SKILL_NAME = /^(?=.{1,128}$)[a-z0-9]+(?:-[a-z0-9]+)*$/;

// src/client/RoleSettings.tsx
var import_react = require("react");

// src/client/api.ts
var RequestError = class extends Error {
  constructor(message2, status) {
    super(message2);
    this.status = status;
  }
  status;
};
function record(value) {
  return typeof value === "object" && value !== null;
}
function strings(value) {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}
function route(value) {
  return record(value) && typeof value.provider === "string" && typeof value.model === "string" && (value.reasoningEffort === void 0 || typeof value.reasoningEffort === "string");
}
function role(value) {
  return record(value) && typeof value.id === "string" && typeof value.name === "string" && typeof value.description === "string" && typeof value.instructions === "string" && strings(value.skills) && Array.isArray(value.routes) && value.routes.every(route);
}
function snapshot(value) {
  return record(value) && typeof value.revision === "string" && (value.source === "saved" || value.source === "imported" || value.source === "defaults") && record(value.config) && value.config.version === 2 && Array.isArray(value.config.roles) && value.config.roles.every(role);
}
function model(value) {
  return record(value) && typeof value.provider === "string" && typeof value.providerName === "string" && typeof value.model === "string" && typeof value.modelName === "string" && (value.defaultEffort === void 0 || typeof value.defaultEffort === "string") && Array.isArray(value.efforts) && value.efforts.every((item) => record(item) && typeof item.id === "string" && typeof item.name === "string" && (item.description === void 0 || typeof item.description === "string"));
}
function options(value) {
  return record(value) && Array.isArray(value.models) && value.models.every(model) && strings(value.warnings) && Array.isArray(value.skills) && value.skills.every((item) => record(item) && typeof item.name === "string" && typeof item.description === "string" && typeof item.modelInvocable === "boolean");
}
async function request(path, parse, signal, body) {
  const response = await fetch(path, {
    method: body === void 0 ? "GET" : "PUT",
    signal,
    credentials: "same-origin",
    cache: "no-store",
    headers: { accept: "application/json", ...body === void 0 ? {} : { "content-type": "application/json" } },
    ...body === void 0 ? {} : { body: JSON.stringify(body) }
  });
  const value = await response.json().catch(() => void 0);
  if (!response.ok) throw new RequestError(record(value) && typeof value.error === "string" ? value.error : `HTTP ${response.status}`, response.status);
  if (!parse(value)) throw new RequestError("Invalid server response", response.status);
  return value;
}
function loadSettings(signal) {
  return request(SETTINGS, snapshot, signal);
}
function loadOptions(signal) {
  return request(OPTIONS, options, signal);
}
function saveSettings(config, revision, signal) {
  return request(SETTINGS, snapshot, signal, { config, revision });
}

// src/client/draft.ts
function draftNotice(feedback, conflict) {
  if (!conflict) return feedback;
  return { kind: "error", message: feedback ? `${conflict} ${feedback.message}` : conflict };
}
async function reloadDraft(action, draft, load) {
  const snapshot2 = await load();
  return { snapshot: snapshot2, draft: action === "undo" ? snapshot2.config : draft };
}
function routeSelection(route2, models) {
  const modelIndex = models?.findIndex((model2) => model2.provider === route2.provider && model2.model === route2.model) ?? -1;
  const live = models?.[modelIndex];
  const effort = route2.reasoningEffort;
  const missingEffort = effort && !live?.efforts.some((item) => item.id === effort) ? effort : void 0;
  return { modelIndex, live, missingEffort };
}
function filterSkills(skills, search, assignableOnly) {
  const term = search.trim().toLowerCase();
  const slash = term.startsWith("/");
  const query = slash ? term.slice(1) : term;
  return skills.filter((skill) => {
    if (slash) return !skill.modelInvocable && skill.name.startsWith(query);
    if (assignableOnly && !skill.modelInvocable) return false;
    return skill.name.includes(query) || skill.description.toLowerCase().includes(query);
  }).sort((a, b) => Number(b.modelInvocable) - Number(a.modelInvocable));
}
function validateDraft(config, skills = [], previous) {
  const issues = [];
  const counts = /* @__PURE__ */ new Map();
  for (const { id } of config.roles) counts.set(id, (counts.get(id) ?? 0) + 1);
  const manual = new Set(skills.filter((skill) => !skill.modelInvocable).map((skill) => skill.name));
  const blocked = new Set(newSkillBindings(config, previous).filter((item) => manual.has(item.name)).map((item) => item.index));
  config.roles.forEach((role2, index) => {
    if (!ROLE_ID.test(role2.id)) issues.push({ role: index, field: "id", key: "invalidId" });
    else if ((counts.get(role2.id) ?? 0) > 1) issues.push({ role: index, field: "id", key: "duplicateId" });
    if (!role2.name.trim()) issues.push({ role: index, field: "name", key: "requiredName" });
    if (role2.skills.length > LIMITS.skills) issues.push({ role: index, field: "skills", key: "tooManySkills" });
    if (role2.skills.some((name2) => !SKILL_NAME.test(name2))) issues.push({ role: index, field: "skills", key: "invalidSkill" });
    if (blocked.has(index)) issues.push({ role: index, field: "skills", key: "manualBlocked" });
  });
  return issues;
}
function newRole(roles, source) {
  const stem = source ? `${source.id.slice(0, 52)}-copy` : "new-role";
  let id = stem;
  let suffix = 2;
  while (roles.some((role2) => role2.id === id)) id = `${stem}-${suffix++}`;
  return source ? { ...source, id, routes: source.routes.map((route2) => ({ ...route2 })), skills: [...source.skills] } : { id, name: "", description: "", instructions: "", routes: [], skills: [] };
}

// src/client/styles.ts
var styles = [
  ".ar { container-type:inline-size; width:100%; max-width:960px; color:var(--dsw-alias-label-primary); font:13px/1.5 var(--dsw-font-family); --ar-border:var(--dsw-alias-border-l2); --ar-muted:var(--dsw-alias-label-tertiary); --ar-accent:var(--dsw-alias-state-business-primary); }",
  ".ar * { box-sizing:border-box; } .ar h2,.ar h3,.ar p { margin:0; } .ar h2 { font-size:17px; font-weight:600; letter-spacing:-.015em; } .ar h3 { font-size:14px; font-weight:600; }",
  ".ar-heading { display:flex; justify-content:space-between; align-items:flex-start; gap:16px; margin-bottom:20px; } .ar-heading p { margin-top:4px; color:var(--ar-muted); }",
  ".ar :where(button,input,select,textarea) { font:inherit; color:inherit; } .ar button { cursor:pointer; } .ar button:disabled { cursor:default; opacity:.45; }",
  ".ar-btn { border:1px solid var(--dsw-alias-border-l4); border-radius:9px; background:var(--dsw-alias-bg-layer-3); padding:7px 12px; min-height:34px; white-space:nowrap; display:inline-flex; gap:6px; align-items:center; justify-content:center; }",
  ".ar-btn[aria-pressed=true] { border-color:var(--ar-accent); background:color-mix(in srgb,var(--ar-accent) 10%,var(--dsw-alias-bg-layer-3)); }",
  ".ar-btn-primary { background:var(--ar-accent); color:var(--dsw-alias-label-on-color, white); border-color:transparent; } .ar-btn-quiet { border-color:transparent; background:transparent; } .ar-btn-danger { color:var(--dsw-alias-state-error-primary); }",
  ".ar button:focus-visible,.ar input:focus-visible,.ar select:focus-visible,.ar textarea:focus-visible { outline:2px solid var(--dsw-focus-ring-color,var(--ar-accent)); outline-offset:2px; }",
  ".ar-input { width:100%; min-width:0; border:1px solid var(--dsw-alias-border-l4); border-radius:9px; background:var(--dsw-alias-bg-layer-3); min-height:36px; padding:7px 10px; } .ar-input::placeholder { color:var(--dsw-alias-label-dimmed); } .ar textarea { resize:vertical; min-height:80px; } .ar textarea.ar-instructions { min-height:148px; } .ar-input[aria-invalid=true] { border-color:var(--dsw-alias-state-error-primary); }",
  ".ar-code { font-family:var(--ds-font-family-code,ui-monospace,monospace); font-size:12px; } .ar-layout { display:grid; grid-template-columns:240px minmax(0,1fr); border:1px solid var(--dsw-alias-settings-card-stroke); border-radius:14px; overflow:hidden; background:var(--dsw-alias-settings-card-fill); min-height:540px; }",
  ".ar-sidebar { border-right:1px solid var(--ar-border); padding:14px 10px; min-width:0; background:var(--dsw-alias-bg-module-platform); } .ar-sidebar-tools { display:flex; flex-direction:column; gap:10px; padding:0 4px 14px; } .ar-list { display:flex; flex-direction:column; gap:4px; max-height:650px; overflow:auto; }",
  ".ar-role { width:100%; text-align:left; border:1px solid transparent; background:transparent; border-radius:9px; padding:10px; display:flex; flex-direction:column; gap:3px; min-width:0; } .ar-role[aria-current=true] { background:var(--dsw-alias-bg-layer-3); border-color:var(--dsw-alias-border-selected); } .ar-role-line { display:flex; gap:6px; align-items:center; width:100%; min-width:0; } .ar-role-name { font-weight:550; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; } .ar-role-meta { color:var(--ar-muted); font-size:12px; text-overflow:ellipsis; overflow:hidden; white-space:nowrap; max-width:100%; }",
  ".ar-dot { width:6px; height:6px; border-radius:50%; background:var(--ar-accent); flex:none; display:inline-block; } .ar-dot-clean { background:var(--dsw-alias-state-success-primary); } .ar-dot-dirty { margin-left:auto; }",
  ".ar-editor { min-width:0; padding:22px 24px; } .ar-editor-head { display:flex; align-items:center; gap:8px; justify-content:space-between; padding-bottom:20px; border-bottom:1px solid var(--ar-border); } .ar-editor-title { min-width:0; } .ar-editor-title h2 { overflow-wrap:anywhere; } .ar-editor-title code { color:var(--ar-muted); } .ar-actions { display:flex; gap:4px; flex-wrap:wrap; flex:none; }",
  ".ar-section { padding-top:22px; } .ar-section + .ar-section { margin-top:22px; border-top:1px solid var(--ar-border); } .ar-section-head { display:flex; justify-content:space-between; align-items:center; gap:10px; margin-bottom:12px; } .ar-section-note { color:var(--ar-muted); font-size:12px; margin-top:5px!important; } .ar-fields { display:grid; grid-template-columns:1fr 1fr; gap:14px; } .ar-field { display:flex; flex-direction:column; gap:6px; min-width:0; } .ar-field-wide { grid-column:1/-1; } .ar-label { font-size:12px; font-weight:550; } .ar-help { color:var(--ar-muted); font-size:12px; } .ar-error { color:var(--dsw-alias-state-error-primary); font-size:12px; }",
  ".ar-route { display:grid; grid-template-columns:24px minmax(0,1fr) 132px; gap:8px; align-items:end; padding:12px 0; border-bottom:1px solid var(--ar-border); } .ar-route:first-child { padding-top:0; } .ar-route-index { align-self:center; color:var(--ar-muted); font-variant-numeric:tabular-nums; } .ar-route-actions { grid-column:2/-1; display:flex; justify-content:flex-end; gap:2px; } .ar-route .ar-btn { padding:5px 8px; min-height:30px; } .ar-route-warning { grid-column:2/-1; color:var(--dsw-alias-state-warn-label,var(--ar-muted)); font-size:12px; } .ar-model-add { margin-top:12px; }",
  ".ar-inherit { border:1px dashed var(--dsw-alias-border-l4); border-radius:9px; padding:16px; color:var(--ar-muted); } .ar-inherit strong { display:block; font-size:13px; color:var(--dsw-alias-label-secondary); font-weight:500; margin-bottom:3px; }",
  ".ar-skills-selected { display:flex; flex-wrap:wrap; gap:6px; margin-bottom:12px; } .ar-chip { display:inline-flex; align-items:center; gap:6px; min-width:0; max-width:100%; border:1px solid var(--dsw-alias-border-l4); border-radius:7px; padding:4px 6px 4px 8px; background:var(--dsw-alias-bg-layer-3); } .ar-chip-text { overflow-wrap:anywhere; } .ar-chip button { border:0; border-radius:4px; background:transparent; padding:0 4px; min-width:24px; min-height:24px; } .ar-chip-unknown { border-style:dashed; color:var(--ar-muted); }",
  ".ar-skill-list { max-height:260px; overflow:auto; border:1px solid var(--ar-border); border-radius:9px; margin-top:8px; } .ar-skill { display:flex; align-items:flex-start; gap:9px; padding:9px 11px; cursor:pointer; } .ar-skill + .ar-skill { border-top:1px solid var(--ar-border); } .ar-skill input { margin:4px 0 0; accent-color:var(--ar-accent); } .ar-skill-text { min-width:0; flex:1; } .ar-skill-name { font-size:12px; overflow-wrap:anywhere; } .ar-skill-desc { color:var(--ar-muted); font-size:12px; margin-top:2px; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; } .ar-skill-disabled { color:var(--ar-muted); cursor:default; } .ar-badge { font-size:11px; color:var(--ar-muted); white-space:nowrap; }",
  ".ar-custom-skill { display:flex; align-items:flex-end; gap:8px; margin-top:14px; } .ar-custom-skill .ar-field { flex:1; } .ar-empty { color:var(--ar-muted); padding:42px 20px; text-align:center; display:flex; flex-direction:column; align-items:center; gap:10px; } .ar-empty h3 { color:var(--dsw-alias-label-primary); } .ar-list .ar-empty { padding:20px 6px; }",
  ".ar-sticky { position:sticky; bottom:0; z-index:1; border-top:1px solid var(--ar-border); background:var(--dsw-alias-settings-card-fill,var(--dsw-alias-bg-layer-3)); padding-top:8px; margin-top:6px; } .ar-sticky .ar-banner { margin-bottom:4px; } .ar-footer { display:flex; align-items:center; gap:12px; justify-content:space-between; padding-top:4px; background:var(--dsw-alias-settings-card-fill,var(--dsw-alias-bg-layer-3)); padding-bottom:10px; margin-top:4px; z-index:1; } .ar-status { display:flex; align-items:center; gap:7px; color:var(--ar-muted); font-size:12px; } .ar-footer-actions { display:flex; gap:8px; } .ar-banner { margin-bottom:12px; padding:10px 12px; border-radius:9px; font-size:12px; overflow-wrap:anywhere; background:var(--dsw-alias-bg-module-platform); } .ar-banner-error { color:var(--dsw-alias-state-error-primary); background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 7%,transparent); } .ar-banner-success { color:var(--dsw-alias-state-success-primary); } .ar-banner-warn { color:var(--dsw-alias-state-warn-label,var(--ar-muted)); } .ar-banner button { margin-top:8px; }",
  ".ar-confirm { border:1px solid var(--dsw-alias-border-l4); border-radius:10px; padding:14px; margin-bottom:14px; background:var(--dsw-alias-bg-layer-3); } .ar-confirm p { margin:4px 0 12px; color:var(--ar-muted); font-size:12px; } .ar-confirm-actions { display:flex; gap:8px; justify-content:flex-end; flex-wrap:wrap; } .ar-fieldset { margin:0; padding:0; border:0; min-width:0; } .ar-back { display:none; }",
  "@media(hover:hover) { .ar-btn:not(:disabled):hover,.ar-role:hover,.ar-skill:not(.ar-skill-disabled):hover { background:var(--dsw-alias-interactive-bg-hover); } .ar-btn-primary:not(:disabled):hover { background:var(--ar-accent); filter:brightness(.94); } .ar-btn-danger:not(:disabled):hover { background:var(--dsw-alias-interactive-bg-hover-danger); } }",
  "@container(max-width:719px) { .ar-layout { grid-template-columns:1fr; min-height:360px; } .ar-sidebar { border-right:0; } .ar-editor { padding:16px; } .ar[data-mobile-editor=true] .ar-sidebar { display:none; } .ar[data-mobile-editor=false] .ar-editor { display:none; } .ar-back { display:inline-flex; margin:0 0 12px -8px; } .ar-heading { flex-direction:column; gap:12px; } .ar-heading .ar-btn { align-self:flex-start; } .ar-editor-head { flex-wrap:wrap; } .ar-fields { grid-template-columns:1fr; } .ar-route { grid-template-columns:20px minmax(0,1fr); } .ar-route > .ar-field:nth-of-type(2) { grid-column:2; } .ar-footer { flex-wrap:wrap; } .ar-footer-actions { margin-left:auto; } .ar-list { max-height:420px; } }",
  "@container(max-width:400px) { .ar-custom-skill { flex-direction:column; align-items:stretch; } .ar-footer-actions { width:100%; } .ar-footer-actions > * { flex:1; } }",
  "@media(pointer:coarse) { .ar input,.ar select,.ar textarea { font-size:16px; } .ar-btn,.ar-route .ar-btn,.ar-chip button { min-height:36px; } .ar-skill { min-height:44px; } }",
  "@media(prefers-reduced-motion:reduce) { .ar * { scroll-behavior:auto; transition:none; } }"
].join("\n");

// src/client/RoleSettings.tsx
var import_jsx_runtime = require("react/jsx-runtime");
function message(error, t) {
  return error instanceof RequestError && error.message === "Invalid server response" ? t("invalidResponse") : error instanceof Error ? error.message : t("requestFailed");
}
function RoleSettings({ t }) {
  const [snapshot2, setSnapshot] = (0, import_react.useState)(null);
  const [draft, setDraft] = (0, import_react.useState)(null);
  const [options2, setOptions] = (0, import_react.useState)(null);
  const [loading, setLoading] = (0, import_react.useState)(true);
  const [refreshing, setRefreshing] = (0, import_react.useState)(true);
  const [pending, setPending] = (0, import_react.useState)(null);
  const busy = pending !== null;
  const [initialError, setInitialError] = (0, import_react.useState)(null);
  const [optionsError, setOptionsError] = (0, import_react.useState)(null);
  const [feedback, setFeedback] = (0, import_react.useState)(null);
  const [conflict, setConflict] = (0, import_react.useState)(false);
  const [confirmation, setConfirmation] = (0, import_react.useState)(null);
  const [selected, setSelected] = (0, import_react.useState)(0);
  const [query, setQuery] = (0, import_react.useState)("");
  const [mobileEditor, setMobileEditor] = (0, import_react.useState)(false);
  const [showValidation, setShowValidation] = (0, import_react.useState)(false);
  const formRef = (0, import_react.useRef)(null);
  const newButton = (0, import_react.useRef)(null);
  const trigger = (0, import_react.useRef)(null);
  const [editSession, setEditSession] = (0, import_react.useState)(0);
  function ask(action) {
    trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setConfirmation(action);
  }
  function cancel() {
    setConfirmation(null);
    requestAnimationFrame(() => trigger.current?.focus());
  }
  const controllers = (0, import_react.useRef)(/* @__PURE__ */ new Set());
  const mounted = (0, import_react.useRef)(true);
  const focusName = (0, import_react.useRef)(false);
  const [loadAttempt, setLoadAttempt] = (0, import_react.useState)(0);
  (0, import_react.useEffect)(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      for (const controller of controllers.current) controller.abort();
      controllers.current.clear();
    };
  }, []);
  (0, import_react.useEffect)(() => {
    const controller = new AbortController();
    controllers.current.add(controller);
    setLoading(true);
    setInitialError(null);
    void loadSettings(controller.signal).then((value) => {
      if (controller.signal.aborted) return;
      setSnapshot(value);
      setDraft(value.config);
    }).catch((error) => {
      if (!controller.signal.aborted) setInitialError(message(error, t));
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
      controllers.current.delete(controller);
    });
    return () => controller.abort();
  }, [loadAttempt]);
  (0, import_react.useEffect)(() => {
    const controller = new AbortController();
    void refreshOptions(controller);
    return () => controller.abort();
  }, []);
  async function refreshOptions(controller = new AbortController()) {
    controllers.current.add(controller);
    setRefreshing(true);
    setOptionsError(null);
    try {
      const value = await loadOptions(controller.signal);
      if (!controller.signal.aborted && mounted.current) setOptions(value);
    } catch (error) {
      if (!controller.signal.aborted && mounted.current) setOptionsError(message(error, t));
    } finally {
      controllers.current.delete(controller);
      if (!controller.signal.aborted && mounted.current) setRefreshing(false);
    }
  }
  const role2 = draft?.roles[selected];
  const savedRoles = new Map(snapshot2?.config.roles.map((item) => [item.id, item]));
  const changedRoles = new Set(draft?.roles.filter((item) => {
    const saved = savedRoles.get(item.id);
    return saved !== item && JSON.stringify(saved) !== JSON.stringify(item);
  }));
  const dirty = !!draft && (changedRoles.size > 0 || draft.roles.length !== savedRoles.size || draft.roles.some((item, i) => item.id !== snapshot2?.config.roles[i]?.id));
  const issues = draft ? validateDraft(draft, options2?.skills, snapshot2?.config) : [];
  const visibleRoles = draft?.roles.map((item, index) => ({ item, index })).filter(({ item }) => `${item.name} ${item.id} ${item.description}`.toLowerCase().includes(query.toLowerCase())) ?? [];
  (0, import_react.useEffect)(() => {
    if (focusName.current && role2) {
      focusName.current = false;
      formRef.current?.querySelector("[data-field=name]")?.focus();
    }
  }, [selected, role2, mobileEditor]);
  function updateRole(value) {
    setDraft((current) => current ? { ...current, roles: current.roles.map((item, index) => index === selected ? value : item) } : current);
    setFeedback(null);
  }
  function addRole(source) {
    if (!draft || draft.roles.length >= LIMITS.roles) return;
    const value = newRole(draft.roles, source);
    setDraft({ ...draft, roles: [value, ...draft.roles] });
    setEditSession((value2) => value2 + 1);
    setSelected(0);
    setQuery("");
    setMobileEditor(true);
    setFeedback(null);
    setShowValidation(false);
    focusName.current = true;
  }
  async function save() {
    if (!draft || !snapshot2 || busy || conflict) return;
    setShowValidation(true);
    const issue = issues.find((item) => item.role === selected) ?? issues[0];
    if (issue) {
      setSelected(issue.role);
      setMobileEditor(true);
      setFeedback({ kind: "error", message: t("validation") });
      requestAnimationFrame(() => formRef.current?.querySelector(`[data-field=${issue.field}]`)?.focus());
      return;
    }
    const controller = new AbortController();
    controllers.current.add(controller);
    setPending("save");
    setFeedback(null);
    try {
      const value = await saveSettings(draft, snapshot2.revision, controller.signal);
      if (!mounted.current || controller.signal.aborted) return;
      setSnapshot(value);
      setDraft(value.config);
      setConflict(false);
      setFeedback({ kind: "success", message: t("saved") });
    } catch (error) {
      if (!mounted.current || controller.signal.aborted) return;
      if (error instanceof RequestError && error.status === 409) setConflict(true);
      else setFeedback({ kind: "error", message: message(error, t) });
    } finally {
      controllers.current.delete(controller);
      if (mounted.current && !controller.signal.aborted) setPending(null);
    }
  }
  async function confirm() {
    const action = confirmation;
    setConfirmation(null);
    if (action === "delete" && draft) {
      setEditSession((value) => value + 1);
      const roles = draft.roles.filter((_, index) => index !== selected);
      const next = Math.min(selected, Math.max(0, roles.length - 1));
      if (!roles.length) setMobileEditor(false);
      setDraft({ ...draft, roles });
      setSelected(next);
      setFeedback(null);
      requestAnimationFrame(() => roles.length ? formRef.current?.querySelector("[data-editor-heading]")?.focus() : newButton.current?.focus());
    } else if ((action === "undo" || action === "sync") && draft) {
      const controller = new AbortController();
      controllers.current.add(controller);
      setPending("reload");
      setFeedback(null);
      try {
        const next = await reloadDraft(action, draft, () => loadSettings(controller.signal));
        if (!mounted.current || controller.signal.aborted) return;
        setSnapshot(next.snapshot);
        setDraft(next.draft);
        setConflict(false);
        if (action === "undo") {
          setEditSession((value) => value + 1);
          setMobileEditor(false);
          setQuery("");
          setSelected(0);
          setShowValidation(false);
          requestAnimationFrame(() => newButton.current?.focus());
        } else setFeedback({ kind: "warn", message: t("synced") });
      } catch (error) {
        if (mounted.current && !controller.signal.aborted) setFeedback({ kind: "error", message: message(error, t) });
      } finally {
        controllers.current.delete(controller);
        if (mounted.current && !controller.signal.aborted) setPending(null);
      }
    }
  }
  const notice = draftNotice(feedback, conflict ? t("conflict") : void 0);
  const status = pending === "reload" ? "loading" : busy ? "saving" : conflict ? "outdated" : dirty ? "dirty" : snapshot2?.source === "imported" ? "pendingImport" : "clean";
  const confirmationKeys = { delete: ["deleteTitle", "deleteHint", "confirmDelete"], undo: ["undoTitle", "undoHint", "confirmUndo"], sync: ["syncTitle", "syncHint", "confirmSync"] };
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ar", "data-mobile-editor": mobileEditor, ref: formRef, children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("style", { children: styles }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ar-heading", children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h2", { children: t("title") }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { children: t("intro") })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: "ar-btn ar-btn-quiet", onClick: () => void refreshOptions(), disabled: refreshing, children: t(refreshing ? "refreshing" : "refresh") })
    ] }),
    optionsError && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "ar-banner ar-banner-error", role: "alert", children: optionsError }),
    options2?.warnings.map((warning, index) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "ar-banner ar-banner-warn", children: warning }, index)),
    snapshot2?.source === "imported" && !dirty && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "ar-banner ar-banner-warn", children: t("imported") }),
    loading ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "ar-empty", role: "status", children: t("loading") }) : initialError ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ar-empty", children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { role: "alert", children: initialError }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: "ar-btn", onClick: () => setLoadAttempt((value) => value + 1), children: t("retry") })
    ] }) : draft && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("fieldset", { className: "ar-fieldset", disabled: busy || confirmation !== null, children: /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ar-layout", children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("aside", { className: "ar-sidebar", "aria-label": t("title"), children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ar-sidebar-tools", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("input", { className: "ar-input", type: "search", placeholder: t("searchRoles"), "aria-label": t("searchRoles"), value: query, onChange: (event) => setQuery(event.target.value) }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("button", { ref: newButton, type: "button", className: "ar-btn", onClick: () => addRole(), disabled: draft.roles.length >= LIMITS.roles, children: [
            "+ ",
            t("newRole")
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ar-help", children: t("roleCount", { count: draft.roles.length }) })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("nav", { className: "ar-list", "aria-label": t("title"), children: [
          visibleRoles.map(({ item, index }) => {
            const changed = changedRoles.has(item);
            return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("button", { type: "button", className: "ar-role", "aria-current": index === selected ? "true" : void 0, onClick: () => {
              setSelected(index);
              setMobileEditor(true);
              setConfirmation(null);
            }, children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "ar-role-line", children: [
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ar-role-name", children: item.name || t("untitled") }),
                changed && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ar-dot ar-dot-dirty", role: "img", "aria-label": t("dirty") })
              ] }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("code", { className: "ar-role-meta ar-code", title: item.id, children: item.id }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ar-role-meta", children: item.routes.length ? t("modelCount", { count: item.routes.length }) : t("inherit") })
            ] }, index);
          }),
          visibleRoles.length === 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "ar-empty", children: t(draft.roles.length ? "noMatch" : "empty") })
        ] })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ar-editor", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("button", { type: "button", className: "ar-btn ar-btn-quiet ar-back", onClick: () => setMobileEditor(false), children: [
          "\u2190 ",
          t("back")
        ] }),
        role2 ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ar-editor-head", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ar-editor-title", tabIndex: -1, "data-editor-heading": true, children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h2", { children: role2.name || t("untitled") }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("code", { className: "ar-code", children: role2.id })
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ar-actions", children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: "ar-btn ar-btn-quiet", disabled: draft.roles.length >= LIMITS.roles, onClick: () => addRole(role2), children: t("duplicate") }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: "ar-btn ar-btn-quiet ar-btn-danger", onClick: () => ask("delete"), children: t("delete") })
            ] })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: "ar-section", "aria-labelledby": "ar-details", children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "ar-section-head", children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h3", { id: "ar-details", children: t("identity") }) }),
            /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ar-fields", children: [
              /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("label", { className: "ar-field", children: [
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ar-label", children: t("name") }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("input", { "data-field": "name", className: "ar-input", maxLength: LIMITS.name, value: role2.name, placeholder: t("namePlaceholder"), onBlur: () => setShowValidation(true), onChange: (event) => updateRole({ ...role2, name: event.target.value }), "aria-invalid": showValidation && issues.some((issue) => issue.role === selected && issue.field === "name") }),
                showValidation && issues.filter((issue) => issue.role === selected && issue.field === "name").map((issue) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ar-error", children: t(issue.key) }, issue.key))
              ] }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("label", { className: "ar-field", children: [
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ar-label", children: t("id") }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("input", { "data-field": "id", className: "ar-input ar-code", maxLength: 64, spellCheck: false, value: role2.id, onBlur: () => setShowValidation(true), onChange: (event) => updateRole({ ...role2, id: event.target.value }), "aria-invalid": showValidation && issues.some((issue) => issue.role === selected && issue.field === "id") }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ar-help", children: t("idHint") }),
                showValidation && issues.filter((issue) => issue.role === selected && issue.field === "id").map((issue) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ar-error", children: t(issue.key) }, issue.key))
              ] }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("label", { className: "ar-field ar-field-wide", children: [
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ar-label", children: t("description") }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("textarea", { className: "ar-input", rows: 2, maxLength: LIMITS.description, value: role2.description, placeholder: t("descriptionPlaceholder"), onChange: (event) => updateRole({ ...role2, description: event.target.value }) })
              ] }),
              /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("label", { className: "ar-field ar-field-wide", children: [
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ar-label", children: t("instructions") }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("textarea", { className: "ar-input ar-instructions", rows: 6, maxLength: LIMITS.instructions, value: role2.instructions, placeholder: t("instructionsPlaceholder"), onChange: (event) => updateRole({ ...role2, instructions: event.target.value }) })
              ] })
            ] })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(Models, { failed: !!optionsError, role: role2, options: options2, update: updateRole, t }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(Skills, { errors: showValidation ? issues.filter((issue) => issue.role === selected && issue.field === "skills").map((issue) => t(issue.key)) : [], failed: !!optionsError, role: role2, options: options2, update: updateRole, t }, `${editSession}-${selected}`)
        ] }) : /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ar-empty", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h3", { children: t("empty") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { children: t("emptyHint") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("button", { type: "button", className: "ar-btn ar-btn-primary", onClick: () => addRole(), children: [
            "+ ",
            t("newRole")
          ] })
        ] })
      ] })
    ] }) }),
    draft && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ar-sticky", children: [
      notice && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: `ar-banner ar-banner-${notice.kind}`, role: notice.kind === "error" ? "alert" : "status", children: [
        notice.message,
        conflict && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: "ar-btn", disabled: busy || confirmation !== null, onClick: () => ask("sync"), children: t("syncDraft") }) })
      ] }),
      confirmation && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ar-confirm", role: "alertdialog", onKeyDown: (event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          cancel();
        }
      }, "aria-labelledby": "ar-confirm-title", "aria-describedby": "ar-confirm-description", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h3", { id: "ar-confirm-title", children: t(confirmationKeys[confirmation][0]) }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { id: "ar-confirm-description", children: t(confirmationKeys[confirmation][1]) }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ar-confirm-actions", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { autoFocus: true, type: "button", className: "ar-btn", onClick: cancel, children: t("cancel") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: "ar-btn ar-btn-danger", onClick: () => void confirm(), children: t(confirmationKeys[confirmation][2]) })
        ] })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ar-footer", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "ar-status", role: "status", "aria-live": "polite", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: `ar-dot ${status === "clean" ? "ar-dot-clean" : ""}` }),
          t(status)
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ar-footer-actions", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: "ar-btn ar-btn-quiet", disabled: !dirty && !conflict || busy || confirmation !== null, onClick: () => ask("undo"), children: t("undo") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: "ar-btn ar-btn-primary", disabled: !dirty && snapshot2?.source !== "imported" || busy || conflict || confirmation !== null, onClick: () => void save(), children: t(pending === "save" ? "saving" : "save") })
        ] })
      ] })
    ] })
  ] });
}
function Models({ failed, role: role2, options: options2, update, t }) {
  function move(index, delta) {
    const routes = [...role2.routes];
    const current = routes[index];
    const target = routes[index + delta];
    if (!current || !target) return;
    routes[index] = target;
    routes[index + delta] = current;
    update({ ...role2, routes });
  }
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: "ar-section", "aria-labelledby": "ar-models", children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ar-section-head", children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h3", { id: "ar-models", children: t("models") }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "ar-help", children: [
        role2.routes.length,
        " / ",
        LIMITS.routes
      ] })
    ] }),
    role2.routes.length === 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ar-inherit", children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("strong", { children: t("inherit") }),
      t("inheritHint")
    ] }),
    role2.routes.map((route2, index) => {
      const { modelIndex, live, missingEffort } = routeSelection(route2, options2?.models);
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ar-route", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ar-route-index", children: index }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("label", { className: "ar-field", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ar-label", children: t("model") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("select", { className: "ar-input", "aria-label": t("index", { index }), value: modelIndex < 0 ? "unavailable" : String(modelIndex), onChange: (event) => {
            const model2 = options2?.models[Number(event.target.value)];
            if (model2) update({ ...role2, routes: role2.routes.map((item, position) => position === index ? { provider: model2.provider, model: model2.model } : item) });
          }, children: [
            modelIndex < 0 && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("option", { value: "unavailable", children: [
              route2.provider,
              " / ",
              route2.model,
              " \xB7 ",
              options2 ? t("unavailable") : t(failed ? "optionsFailed" : "loadingOptions")
            ] }),
            options2?.models.map((model2, position) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("option", { value: position, children: [
              model2.providerName,
              " / ",
              model2.modelName
            ] }, position))
          ] })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("label", { className: "ar-field", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ar-label", children: t("effort") }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("select", { className: "ar-input", "aria-label": `${t("index", { index })} ${t("effort")}`, value: route2.reasoningEffort ?? "", disabled: !live || live.efforts.length === 0 && !route2.reasoningEffort, onChange: (event) => update({ ...role2, routes: role2.routes.map((item, position) => {
            if (position !== index) return item;
            return event.target.value ? { ...item, reasoningEffort: event.target.value } : { provider: item.provider, model: item.model };
          }) }), children: [
            /* @__PURE__ */ (0, import_jsx_runtime.jsx)("option", { value: "", children: t(live && live.efforts.length === 0 ? "noEffort" : "defaultEffort") }),
            missingEffort && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("option", { value: missingEffort, children: [
              missingEffort,
              live && ` \xB7 ${t("unavailable")}`
            ] }),
            live?.efforts.map((effort) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)("option", { value: effort.id, children: effort.name }, effort.id))
          ] })
        ] }),
        options2 && !live && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "ar-route-warning", children: t("unavailableHint") }),
        live && missingEffort && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "ar-route-warning", children: t("unavailableEffort") }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ar-route-actions", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: "ar-btn ar-btn-quiet", "aria-label": `${t("index", { index })} ${t("moveUp")}`, title: t("moveUp"), disabled: index === 0, onClick: () => move(index, -1), children: "\u2191" }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: "ar-btn ar-btn-quiet", "aria-label": `${t("index", { index })} ${t("moveDown")}`, title: t("moveDown"), disabled: index === role2.routes.length - 1, onClick: () => move(index, 1), children: "\u2193" }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: "ar-btn ar-btn-quiet", "aria-label": `${t("index", { index })} ${t("removeModel")}`, onClick: () => update({ ...role2, routes: role2.routes.filter((_, position) => position !== index) }), children: t("removeModel") })
        ] })
      ] }, index);
    }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("button", { type: "button", className: "ar-btn ar-model-add", disabled: !options2?.models.length || role2.routes.length >= LIMITS.routes, onClick: () => {
      const first = options2?.models[0];
      if (first) update({ ...role2, routes: [...role2.routes, { provider: first.provider, model: first.model }] });
    }, children: [
      "+ ",
      t("addModel")
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "ar-section-note", children: t(!options2 ? failed ? "optionsFailed" : "loadingOptions" : options2.models.length ? "routingHint" : "noModels") })
  ] });
}
function Skills({ failed, role: role2, options: options2, update, t, errors }) {
  const [search, setSearch] = (0, import_react.useState)("");
  const [custom, setCustom] = (0, import_react.useState)("");
  const [error, setError] = (0, import_react.useState)(null);
  const [assignableOnly, setAssignableOnly] = (0, import_react.useState)(false);
  const slashSearch = search.trimStart().startsWith("/");
  const skills = filterSkills(options2?.skills ?? [], search, assignableOnly);
  function add() {
    if (!options2) return;
    const name2 = custom.trim();
    const known = options2.skills.find((skill) => skill.name === name2);
    if (!SKILL_NAME.test(name2)) return setError(t("invalidSkill"));
    if (role2.skills.includes(name2)) return setError(t("skillExists"));
    if (known && !known.modelInvocable) return setError(t("manualBlocked"));
    if (role2.skills.length >= LIMITS.skills) return setError(t("tooManySkills"));
    update({ ...role2, skills: [...role2.skills, name2] });
    setCustom("");
    setError(null);
  }
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("section", { className: "ar-section", "aria-labelledby": "ar-skills", children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ar-section-head", children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h3", { id: "ar-skills", children: t("skills") }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ar-help", children: t("skillLimit", { count: role2.skills.length }) })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "ar-section-note", children: t("skillHint") }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "ar-section-note", children: t("skillEffect") }),
    errors.map((text) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "ar-error", role: "alert", children: text }, text)),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "ar-skills-selected", children: role2.skills.map((name2) => {
      const known = options2?.skills.find((skill) => skill.name === name2);
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: `ar-chip ${options2 && !known ? "ar-chip-unknown" : ""}`, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ar-chip-text ar-code", title: known?.description, children: name2 }),
        options2 && !known && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ar-badge", children: t("unknownSkill") }),
        known && !known.modelInvocable && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ar-badge", children: t("manualOnly") }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", "aria-label": `${t("removeSkill")} ${name2}`, onClick: () => update({ ...role2, skills: role2.skills.filter((skill) => skill !== name2) }), children: "\xD7" })
      ] }, name2);
    }) }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ar-section-head", children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("input", { "data-field": "skills", className: "ar-input", type: "search", value: search, placeholder: t("searchSkills"), "aria-label": t("searchSkills"), onChange: (event) => setSearch(event.target.value) }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: "ar-btn", "aria-pressed": assignableOnly && !slashSearch, onClick: () => {
        if (slashSearch) setSearch("");
        setAssignableOnly(slashSearch || !assignableOnly);
      }, children: t("assignableOnly") })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "ar-skill-list", children: !options2 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "ar-empty", role: "status", children: t(failed ? "optionsFailed" : "loadingOptions") }) : skills.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "ar-empty", children: t("noSkills") }) : skills.map((skill) => {
      const checked = role2.skills.includes(skill.name);
      if (!skill.modelInvocable) return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ar-skill ar-skill-disabled", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "ar-skill-text", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("code", { className: "ar-skill-name ar-code", children: [
            "/",
            skill.name
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ar-skill-desc", children: skill.description })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ar-badge", children: t("manualOnly") })
      ] }, skill.name);
      const disabled = !checked && role2.skills.length >= LIMITS.skills;
      return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("label", { className: `ar-skill ${disabled ? "ar-skill-disabled" : ""}`, children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("input", { type: "checkbox", checked, disabled, onChange: () => update({ ...role2, skills: checked ? role2.skills.filter((name2) => name2 !== skill.name) : [...role2.skills, skill.name] }) }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "ar-skill-text", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ar-skill-name ar-code", children: skill.name }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ar-skill-desc", children: skill.description })
        ] })
      ] }, skill.name);
    }) }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "ar-custom-skill", children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("label", { className: "ar-field", children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "ar-label", children: t("customSkill") }),
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("input", { className: "ar-input ar-code", disabled: !options2, value: custom, maxLength: 128, placeholder: t("customSkillPlaceholder"), "aria-invalid": error !== null, "aria-describedby": error ? "ar-skill-error" : void 0, onChange: (event) => {
          setCustom(event.target.value);
          setError(null);
        }, onKeyDown: (event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            add();
          }
        } })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { type: "button", className: "ar-btn", disabled: !options2 || !custom.trim() || role2.skills.length >= LIMITS.skills, onClick: add, children: t("addSkill") })
    ] }),
    error && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { id: "ar-skill-error", className: "ar-error", role: "alert", children: error })
  ] });
}

// src/client/locales.ts
var en = {
  title: "Reusable roles",
  pendingImport: "Import pending",
  optionsFailed: "Refresh the model and skill list to try again.",
  intro: "Run /playbook in chat after a task. Paste the steps you want to reuse into a role\u2019s instructions.",
  searchRoles: "Search roles",
  newRole: "New role",
  refresh: "Refresh models & skills",
  refreshing: "Refreshing\u2026",
  loading: "Loading roles\u2026",
  loadingOptions: "Loading models and skills\u2026",
  retry: "Try again",
  empty: "Create your first role",
  emptyHint: "Give a recurring task its own instructions and model.",
  noMatch: "No matching roles.",
  noSkills: "No matching skills.",
  untitled: "Untitled role",
  back: "Back to roles",
  duplicate: "Duplicate",
  delete: "Delete role",
  deleteTitle: "Delete this role?",
  deleteHint: "This removes the role from your draft. Save to apply.",
  cancel: "Cancel",
  confirmDelete: "Delete",
  identity: "Role details",
  name: "Name",
  namePlaceholder: "e.g. Meeting notes",
  id: "Role ID",
  idHint: "Used when starting an agent. Lowercase letters, digits, dots, underscores and hyphens.",
  description: "Responsibility",
  descriptionPlaceholder: "When should you use this role?",
  instructions: "Instructions",
  instructionsPlaceholder: "Separate decisions from suggestions. Flag missing owners and dates for follow-up.",
  models: "Models",
  inherit: "Inherit conversation",
  inheritHint: "No model configured. This role uses the conversation\u2019s model.",
  routingHint: "Uses the first available model in order. Select an index starting at 0 to use a specific model. No retry after activation.",
  model: "Model",
  effort: "Reasoning effort",
  defaultEffort: "Model default",
  noEffort: "Not supported",
  unavailable: "Unavailable",
  unavailableHint: "This model is no longer listed. Its configuration is preserved.",
  unavailableEffort: "This reasoning effort is no longer listed. Choose a supported value.",
  addModel: "Add model",
  noModels: "No models are listed. Refresh after configuring a provider in DSH.",
  moveUp: "Move up",
  moveDown: "Move down",
  removeModel: "Remove model",
  skills: "Skills",
  skillHint: "The agent is instructed to load these skills. Add project skills by name.",
  skillEffect: "Type / to find manual commands. Run them in chat, e.g. /how. Only selectable skills can be assigned to a role.",
  searchSkills: "Search by name or description",
  assignableOnly: "Assignable only",
  manualOnly: "Manual only",
  unknownSkill: "Not in this catalog",
  customSkill: "Project skill name",
  customSkillPlaceholder: "e.g. source-check",
  addSkill: "Add skill",
  removeSkill: "Remove skill",
  skillExists: "This skill is already selected.",
  invalidSkill: "Use lowercase letters and digits separated by hyphens, up to 128 characters.",
  tooManySkills: "A role can have up to 16 skills.",
  manualBlocked: "This skill only supports manual invocation.",
  invalidId: "Enter a valid role ID, up to 64 characters.",
  duplicateId: "This role ID is already in use.",
  requiredName: "Enter a role name.",
  validation: "Review the highlighted fields before saving.",
  dirty: "Unsaved changes",
  clean: "Saved",
  save: "Save changes",
  saving: "Saving\u2026",
  saved: "Changes saved.",
  undo: "Undo changes",
  undoTitle: "Discard all unsaved changes?",
  undoHint: "Reload the latest saved settings and discard your draft.",
  confirmUndo: "Discard changes",
  requestFailed: "The request failed. Try again.",
  invalidResponse: "The server returned an invalid response.",
  conflict: "Settings changed elsewhere. Your draft is preserved.",
  outdated: "Out of date",
  syncDraft: "Keep draft & sync revision",
  syncTitle: "Keep your draft over the latest settings?",
  syncHint: "This keeps your draft and reads the latest revision. Your next save replaces the current saved configuration.",
  confirmSync: "Keep my draft",
  synced: "Revision synced. Review your draft, then save to replace the current settings.",
  imported: "Imported existing role routes. Save to keep them in the new format.",
  roleCount: "{count} roles",
  modelCount: "{count} models",
  selectedCount: "{count} selected",
  skillLimit: "{count} / 16 skills",
  index: "Model {index}",
  close: "Close"
};
var zh = {
  pendingImport: "\u5F85\u4FDD\u5B58\u65B0\u683C\u5F0F",
  optionsFailed: "\u76EE\u5F55\u52A0\u8F7D\u5931\u8D25\uFF0C\u8BF7\u5237\u65B0\u6A21\u578B\u4E0E\u6280\u80FD\u3002",
  title: "\u5E38\u7528\u89D2\u8272",
  intro: "\u4EFB\u52A1\u5B8C\u6210\u540E\uFF0C\u5728\u804A\u5929\u4E2D\u8F93\u5165 /playbook\u3002\u628A\u4E0B\u6B21\u8FD8\u4F1A\u7528\u5230\u7684\u505A\u6CD5\u8D34\u8FDB\u89D2\u8272\u7684\u300C\u6307\u4EE4\u300D\u3002",
  searchRoles: "\u641C\u7D22\u89D2\u8272",
  newRole: "\u65B0\u5EFA\u89D2\u8272",
  refresh: "\u5237\u65B0\u6A21\u578B\u4E0E\u6280\u80FD",
  refreshing: "\u5237\u65B0\u4E2D\u2026",
  loading: "\u6B63\u5728\u52A0\u8F7D\u89D2\u8272\u2026",
  loadingOptions: "\u6B63\u5728\u52A0\u8F7D\u6A21\u578B\u4E0E\u6280\u80FD\u2026",
  retry: "\u91CD\u8BD5",
  empty: "\u521B\u5EFA\u7B2C\u4E00\u4E2A\u89D2\u8272",
  emptyHint: "\u4E3A\u5E38\u7528\u4EFB\u52A1\u8BBE\u7F6E\u4E13\u5C5E\u6307\u4EE4\u4E0E\u6A21\u578B\u3002",
  noMatch: "\u6CA1\u6709\u5339\u914D\u7684\u89D2\u8272\u3002",
  noSkills: "\u6CA1\u6709\u5339\u914D\u7684\u6280\u80FD\u3002",
  untitled: "\u672A\u547D\u540D\u89D2\u8272",
  back: "\u8FD4\u56DE\u89D2\u8272\u5217\u8868",
  duplicate: "\u590D\u5236",
  delete: "\u5220\u9664\u89D2\u8272",
  deleteTitle: "\u5220\u9664\u6B64\u89D2\u8272\uFF1F",
  deleteHint: "\u5C06\u4ECE\u8349\u7A3F\u4E2D\u79FB\u9664\u6B64\u89D2\u8272\uFF0C\u4FDD\u5B58\u540E\u751F\u6548\u3002",
  cancel: "\u53D6\u6D88",
  confirmDelete: "\u5220\u9664",
  identity: "\u89D2\u8272\u4FE1\u606F",
  name: "\u540D\u79F0",
  namePlaceholder: "\u4F8B\u5982 \u4F1A\u8BAE\u7EAA\u8981\u6574\u7406",
  id: "\u89D2\u8272 ID",
  idHint: "\u542F\u52A8\u4EE3\u7406\u65F6\u4F7F\u7528\u3002\u53EF\u7528\u5C0F\u5199\u5B57\u6BCD\u3001\u6570\u5B57\u3001\u70B9\u3001\u4E0B\u5212\u7EBF\u548C\u8FDE\u5B57\u7B26\u3002",
  description: "\u804C\u8D23",
  descriptionPlaceholder: "\u9047\u5230\u4EC0\u4E48\u4EFB\u52A1\u65F6\u4F7F\u7528\u8FD9\u4E2A\u89D2\u8272\uFF1F",
  instructions: "\u6307\u4EE4",
  instructionsPlaceholder: "\u5148\u533A\u5206\u5DF2\u786E\u8BA4\u7684\u51B3\u5B9A\u548C\u5EFA\u8BAE\uFF0C\u518D\u5217\u884C\u52A8\u9879\u3002\u8D1F\u8D23\u4EBA\u6216\u671F\u9650\u4E0D\u660E\u786E\u65F6\uFF0C\u6807\u4E3A\u5F85\u786E\u8BA4\u3002",
  models: "\u6A21\u578B",
  inherit: "\u7EE7\u627F\u5F53\u524D\u5BF9\u8BDD",
  inheritHint: "\u672A\u914D\u7F6E\u6A21\u578B\u65F6\uFF0C\u4F7F\u7528\u5F53\u524D\u5BF9\u8BDD\u7684\u6A21\u578B\u3002",
  routingHint: "\u6309\u987A\u5E8F\u4F7F\u7528\u9996\u4E2A\u53EF\u7528\u6A21\u578B\uFF0C\u4E5F\u53EF\u624B\u52A8\u6307\u5B9A\u5E8F\u53F7\uFF0C\u5E8F\u53F7\u4ECE 0 \u5F00\u59CB\u3002\u6FC0\u6D3B\u540E\u4E0D\u91CD\u8BD5\u3002",
  model: "\u6A21\u578B",
  effort: "\u63A8\u7406\u6863\u4F4D",
  defaultEffort: "\u6A21\u578B\u9ED8\u8BA4",
  noEffort: "\u4E0D\u652F\u6301\u63A8\u7406\u6863\u4F4D",
  unavailable: "\u5F53\u524D\u4E0D\u53EF\u7528",
  unavailableHint: "\u6B64\u6A21\u578B\u5DF2\u4E0D\u5728\u76EE\u5F55\u4E2D\uFF0C\u914D\u7F6E\u4ECD\u4F1A\u4FDD\u7559\u3002",
  unavailableEffort: "\u6B64\u63A8\u7406\u6863\u4F4D\u5DF2\u4E0D\u5728\u76EE\u5F55\u4E2D\uFF0C\u8BF7\u9009\u62E9\u652F\u6301\u7684\u6863\u4F4D\u3002",
  addModel: "\u6DFB\u52A0\u6A21\u578B",
  noModels: "\u76EE\u5F55\u4E2D\u6682\u65E0\u6A21\u578B\u3002\u5728 DSH \u914D\u7F6E\u63D0\u4F9B\u5546\u540E\u5237\u65B0\u3002",
  moveUp: "\u4E0A\u79FB",
  moveDown: "\u4E0B\u79FB",
  removeModel: "\u79FB\u9664\u6A21\u578B",
  skills: "\u6280\u80FD",
  skillHint: "\u6307\u5BFC\u4EE3\u7406\u52A0\u8F7D\u6240\u9009\u6280\u80FD\u3002\u9879\u76EE\u6280\u80FD\u53EF\u6309\u540D\u79F0\u6DFB\u52A0\u3002",
  skillEffect: "\u8F93\u5165 / \u67E5\u627E\u624B\u52A8\u547D\u4EE4\uFF0C\u5728\u804A\u5929\u4E2D\u8F93\u5165 /how \u7B49\u547D\u4EE4\u4F7F\u7528\u3002\u53EF\u52FE\u9009\u7684\u6280\u80FD\u4F1A\u5728\u65B0\u4EE3\u7406\u542F\u52A8\u65F6\u6309\u9879\u76EE\u6821\u9A8C\u3002",
  searchSkills: "\u6309\u540D\u79F0\u6216\u63CF\u8FF0\u641C\u7D22\u6280\u80FD",
  assignableOnly: "\u4EC5\u53EF\u7ED1\u5B9A",
  manualOnly: "\u4EC5\u9650\u624B\u52A8\u8C03\u7528",
  unknownSkill: "\u672A\u5728\u5F53\u524D\u76EE\u5F55\u4E2D",
  customSkill: "\u9879\u76EE\u6280\u80FD\u540D\u79F0",
  customSkillPlaceholder: "\u4F8B\u5982 source-check",
  addSkill: "\u6DFB\u52A0\u6280\u80FD",
  removeSkill: "\u79FB\u9664\u6280\u80FD",
  skillExists: "\u6B64\u6280\u80FD\u5DF2\u88AB\u9009\u62E9\u3002",
  invalidSkill: "\u6280\u80FD\u540D\u4F7F\u7528\u5C0F\u5199\u5B57\u6BCD\u3001\u6570\u5B57\u548C\u8FDE\u5B57\u7B26\uFF0C\u6700\u591A 128 \u4E2A\u5B57\u7B26\u3002",
  tooManySkills: "\u6BCF\u4E2A\u89D2\u8272\u6700\u591A\u53EF\u9009 16 \u9879\u6280\u80FD\u3002",
  manualBlocked: "\u6B64\u6280\u80FD\u4EC5\u652F\u6301\u624B\u52A8\u8C03\u7528\u3002",
  invalidId: "\u8BF7\u8F93\u5165\u5408\u6CD5\u7684\u89D2\u8272 ID\uFF0C\u6700\u591A 64 \u4E2A\u5B57\u7B26\u3002",
  duplicateId: "\u6B64\u89D2\u8272 ID \u5DF2\u88AB\u4F7F\u7528\u3002",
  requiredName: "\u8BF7\u8F93\u5165\u89D2\u8272\u540D\u79F0\u3002",
  validation: "\u8BF7\u68C0\u67E5\u6807\u51FA\u7684\u5B57\u6BB5\u540E\u518D\u4FDD\u5B58\u3002",
  dirty: "\u6709\u672A\u4FDD\u5B58\u7684\u66F4\u6539",
  clean: "\u5DF2\u4FDD\u5B58",
  save: "\u4FDD\u5B58\u66F4\u6539",
  saving: "\u4FDD\u5B58\u4E2D\u2026",
  saved: "\u66F4\u6539\u5DF2\u4FDD\u5B58\u3002",
  undo: "\u64A4\u9500\u66F4\u6539",
  undoTitle: "\u653E\u5F03\u5168\u90E8\u672A\u4FDD\u5B58\u7684\u66F4\u6539\uFF1F",
  undoHint: "\u5C06\u91CD\u65B0\u8BFB\u53D6\u6700\u65B0\u4FDD\u5B58\u7684\u914D\u7F6E\uFF0C\u5E76\u653E\u5F03\u5F53\u524D\u8349\u7A3F\u3002",
  confirmUndo: "\u653E\u5F03\u66F4\u6539",
  requestFailed: "\u8BF7\u6C42\u5931\u8D25\uFF0C\u8BF7\u91CD\u8BD5\u3002",
  invalidResponse: "\u670D\u52A1\u7AEF\u8FD4\u56DE\u7684\u6570\u636E\u683C\u5F0F\u4E0D\u6B63\u786E\u3002",
  conflict: "\u8BBE\u7F6E\u5DF2\u5728\u5176\u4ED6\u4F4D\u7F6E\u66F4\u6539\u3002\u4F60\u7684\u8349\u7A3F\u5DF2\u4FDD\u7559\u3002",
  outdated: "\u7248\u672C\u5DF2\u8FC7\u671F",
  syncDraft: "\u4FDD\u7559\u8349\u7A3F\u5E76\u540C\u6B65\u7248\u672C",
  syncTitle: "\u4F7F\u7528\u4F60\u7684\u8349\u7A3F\u66FF\u6362\u6700\u65B0\u8BBE\u7F6E\uFF1F",
  syncHint: "\u5C06\u4FDD\u7559\u8349\u7A3F\u5E76\u8BFB\u53D6\u6700\u65B0\u7248\u672C\u3002\u4E0B\u6B21\u4FDD\u5B58\u4F1A\u66FF\u6362\u5F53\u524D\u5DF2\u4FDD\u5B58\u7684\u914D\u7F6E\u3002",
  confirmSync: "\u4FDD\u7559\u6211\u7684\u8349\u7A3F",
  synced: "\u7248\u672C\u5DF2\u540C\u6B65\u3002\u8BF7\u68C0\u67E5\u8349\u7A3F\uFF0C\u518D\u4FDD\u5B58\u4EE5\u66FF\u6362\u5F53\u524D\u8BBE\u7F6E\u3002",
  imported: "\u5DF2\u5BFC\u5165\u539F\u6709\u89D2\u8272\u8DEF\u7531\uFF0C\u4FDD\u5B58\u540E\u5C06\u4F7F\u7528\u65B0\u683C\u5F0F\u3002",
  roleCount: "{count} \u4E2A\u89D2\u8272",
  modelCount: "{count} \u4E2A\u6A21\u578B",
  selectedCount: "\u5DF2\u9009 {count} \u9879",
  skillLimit: "{count} / 16 \u9879\u6280\u80FD",
  index: "\u6A21\u578B {index}",
  close: "\u5173\u95ED"
};

// src/client/index.tsx
var name = `${PLUGIN_ID}-client`;
var inject = ["slots", "locale"];
function apply(ctx) {
  const namespace = "settings.agent-router";
  ctx.effect(() => ctx.locale.register(namespace, { en, zh }), "agent-router: editor copy");
  ctx.slots.inject("plugins.bundle.config", () => ctx.slots.register({
    name: "plugins.bundle.config",
    key: PLUGIN_ID,
    locale: namespace
  }, RoleSettings));
}

		return module.exports;
	}
});
