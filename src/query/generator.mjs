import { compileQuery, cppString, digest, emitExpression, queryIdentity, QueryError, QUERY_VERSION, QUERY_ABI, QUERY_STATUS } from './compiler.mjs';
export { queryIdentity } from './compiler.mjs';
function integerLimit(value, fallback, maximum, name) {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) throw new QueryError('policy', 'invalid_limit', `${name} must be an integer in 1..${maximum}`);
  return value;
}
export function queryLimits(spec) {
  const limits = spec.limits ?? {};
  return { maxOperations: integerLimit(limits.maxOperations, 4096, 1000000, 'maxOperations'), maxOutputBytes: integerLimit(limits.maxOutputBytes, 65536, 16777216, 'maxOutputBytes'), maxInputBytes: integerLimit(limits.maxInputBytes, 65536, 16777216, 'maxInputBytes'), compileTimeoutMs: integerLimit(limits.compileTimeoutMs, 30000, 120000, 'compileTimeoutMs'), executionTimeoutMs: integerLimit(limits.executionTimeoutMs, 2000, 30000, 'executionTimeoutMs') };
}

export function generateQueryModule(spec, { policy, trustedRecipe, binding } = {}) {
  const limits = queryLimits(spec);
  if (spec.version !== QUERY_VERSION) throw new QueryError('policy', 'query_version', `Expected ${QUERY_VERSION}`);
  let ir, body, preamble, targetBinding;
  if (trustedRecipe) {
    if (!trustedRecipe.id || !trustedRecipe.version || typeof trustedRecipe.source !== 'string') throw new QueryError('policy', 'trusted_recipe', 'A versioned package recipe is required');
    body = trustedRecipe.source; preamble = trustedRecipe.preamble ?? ''; targetBinding = trustedRecipe.targetBinding ?? '';
  } else {
    ir = compileQuery(spec, policy); const type = policy.types[ir.targetType];
    if (!binding || typeof binding.preamble !== 'string' || typeof binding.targetBinding !== 'string') throw new QueryError('policy', 'target_binding', 'An internal audited target binding is required');
    preamble = binding.preamble; targetBinding = binding.targetBinding;
    body = ir.outputs.map(o => `output.emit(${cppString(o.key)}, ${emitExpression(o.value, type)});`).join('\n');
  }
  const queryHash = queryIdentity(spec);
  const policyHash = ir?.policyHash ?? digest({ id: trustedRecipe.id, version: trustedRecipe.version, source: trustedRecipe.source, preamble, targetBinding });
  const source = `// Generated ${QUERY_VERSION}; query ${queryHash}; policy ${policyHash}\n${runtimeSource(limits)}\n${preamble}\nextern "C" UE427_QUERY_EXPORT ${QUERY_ABI} {\n  if (!writeOutput || (!inputUtf8 && inputBytes) || inputBytes > ${limits.maxInputBytes}u) return 1;\n  QueryOutput output(outputContext, writeOutput, ${limits.maxOutputBytes}u);\n  try {\n    if (${ir?.cost ?? 1}u > ${limits.maxOperations}u) throw QueryBudget{};\n    ${targetBinding}\n    ${body}\n    output.finish();\n    return 0;\n  } catch (const QueryBudget&) { return 2; }\n    catch (const QuerySerialization&) { return 5; }\n    catch (...) { return 4; }\n}\n`;
  return { version: QUERY_VERSION, queryHash, policyHash, sourceHash: digest(source), source, abi: QUERY_ABI, exports: ['UE427QueryRun'], statuses: QUERY_STATUS, limits, ir: ir ?? null, trust: trustedRecipe ? 'audited-package-recipe' : 'constrained-source', expectedRuntime: spec.expectedRuntime ?? null };
}
function runtimeSource(limits) {
  return `#include <string>
#include <sstream>
#include <iomanip>
#include <cmath>
#include <stdexcept>
#include <limits>
#include <type_traits>
template<class T> static double query_number(T value) { static_assert(std::is_arithmetic<T>::value, "Approved numbers must have built-in arithmetic types"); return double(value); }
template<class T> static bool query_boolean(T value) { static_assert(std::is_same<T, bool>::value, "Approved booleans must be bool"); return value; }
template<class T> static std::string query_string(T value) { static_assert(std::is_same<T, std::string>::value, "Approved string values require a native string type"); return value; }
#if defined(_WIN32)
#define UE427_QUERY_EXPORT __declspec(dllexport)
#else
#define UE427_QUERY_EXPORT __attribute__((visibility("default")))
#endif
struct QueryBudget {};
struct QuerySerialization {};
static std::string query_string(const char* value) {
  if (!value) throw QuerySerialization{};
  std::string copied;
  for (unsigned index = 0; index <= ${limits.maxOutputBytes}u; ++index) {
    if (!value[index]) return copied;
    if (index == ${limits.maxOutputBytes}u) throw QueryBudget{};
    copied += value[index];
  }
  throw QueryBudget{};
}
static double query_divide(double a, double b) { if (b == 0) throw std::runtime_error("division by zero"); return a / b; }
static double query_modulo(double a, double b) { if (b == 0) throw std::runtime_error("division by zero"); return std::fmod(a, b); }
static std::string query_quote(const std::string& text) {
  std::string out = "\\\"";
  const char* hex = "0123456789abcdef";
  for (unsigned char c : text) {
    if (c == '"' || c == '\\\\') { out += '\\\\'; out += char(c); }
    else if (c < 32) { out += "\\\\u00"; out += hex[c >> 4]; out += hex[c & 15]; }
    else out += char(c);
  }
  return out + "\\\"";
}
struct QueryOutput {
  void* context; void(*write)(void*, const char*, unsigned); unsigned maxBytes;
  std::string json = "{"; bool first = true; bool raw = false;
  QueryOutput(void* c, void(*w)(void*, const char*, unsigned), unsigned limit) : context(c), write(w), maxBytes(limit) {}
  void checkBudget() { if (json.size() > maxBytes) throw QueryBudget{}; }
  void append(const std::string& key, const std::string& value) {
    if (raw) throw QuerySerialization{};
    if (!first) json += ','; first = false;
    json += query_quote(key) + ':' + value; checkBudget();
  }
  void emit(const std::string& key, double value) {
    if (!std::isfinite(value)) throw QuerySerialization{};
    std::ostringstream stream; stream.imbue(std::locale::classic()); stream << std::setprecision(17) << value; append(key, stream.str());
  }
  void emit(const std::string& key, bool value) { append(key, value ? "true" : "false"); }
  void emit(const std::string& key, const std::string& value) { append(key, query_quote(value)); }
  void emitJson(const std::string& value) { if (!first || raw) throw QuerySerialization{}; json = value; raw = true; checkBudget(); }
  void finish() { if (!raw) json += '}'; checkBudget(); write(context, json.data(), unsigned(json.size())); }
};`;
}

export function createUeBuildPlan(spec, options = {}) {
  const { engineRoot, projectFile, engineIdentity, bridgeIdentity, toolchainIdentity, moduleIdentity, policy, binding, trustedRecipe } = options;
  if (![engineRoot, projectFile].every(v => typeof v === 'string' && v.length) || !engineIdentity || !bridgeIdentity || !toolchainIdentity || !moduleIdentity) throw new QueryError('policy', 'build_identity', 'Explicit engine, project, bridge, toolchain and module identities are required');
  const generated = generateQueryModule(spec, { policy, binding, trustedRecipe });
  const identity = { queryHash: generated.queryHash, sourceHash: generated.sourceHash, policyHash: generated.policyHash, engine: engineIdentity, bridge: bridgeIdentity, toolchain: toolchainIdentity, module: moduleIdentity, expectedRuntime: spec.expectedRuntime ?? null };
  return { kind: 'ue427-isolated-build-plan', verified: false, executionAuthorized: false, ...generated, identity, identityHash: digest(identity), isolation: { root: 'unique-os-temp-directory', noProjectWrites: true, noEngineWrites: true, pluginName: moduleIdentity.id }, inputs: { projectFile, engineRoot }, build: { executable: `${engineRoot}/Engine/Build/BatchFiles/RunUAT.bat`, arguments: ['BuildPlugin', '-Plugin=<isolated-temp-plugin.uplugin>', '-Package=<isolated-temp-package>', '-TargetPlatforms=Win64', '-Rocket'], shellRequiredForBatch: true, executor: 'explicitly-authorized-uat-runner', ubt: { executable: `${engineRoot}/Engine/Binaries/DotNET/UnrealBuildTool.exe`, target: 'UE4Editor', platform: 'Win64', configuration: 'Development', project: '<isolated-temp-host.uproject>' } }, requiredChecks: ['UE4.27 headers and linker inputs', 'target lifetime and game thread', 'non-reentrant execution', 'expected runtime identity before loading', 'module hash before loading', 'disabled domain policy', 'bounded copied output and unload after callback'] };
}
