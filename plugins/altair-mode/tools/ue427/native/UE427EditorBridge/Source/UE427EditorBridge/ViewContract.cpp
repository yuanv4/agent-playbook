#include "ViewContract.h"

namespace
{
// The only place these wire identity literals exist in the native module.
const TCHAR* const PluginVersionLiteral = TEXT("0.12.4");
const TCHAR* const ModuleNameLiteral = TEXT("UE427EditorBridge");
const TCHAR* const BuildIdLiteral = TEXT("UE427EditorBridge-0.12.4-cpp-query-v1");

const TCHAR* const ReportVersionBlueprint = TEXT("ue427-editor-report-v2");
const TCHAR* const ReportVersionData = TEXT("ue427-data-report-v1");
const TCHAR* const ReportVersionMaterial = TEXT("ue427-material-report-v1");
const TCHAR* const ReportVersionNiagara = TEXT("ue427-niagara-report-v2");

// Scope strings describe exactly what the selected view covers.
const TCHAR* const ScopeBlueprintFull = TEXT("loaded-blueprint-generated-functions-selected-inherited-contracts-graphs-umg-tree-slots-canvas-text-and-widget-animations");
const TCHAR* const ScopeBlueprintFunctions = TEXT("loaded-blueprint-generated-functions-and-selected-inherited-contracts");
const TCHAR* const ScopeBlueprintDefaults = TEXT("existing-generated-cdo-and-stored-scs-effective-templates-selected-properties-and-override-records");
const TCHAR* const ScopeData = TEXT("data-asset-instance-or-ordinary-data-table-reflection");
const TCHAR* const ScopeMaterial = TEXT("local-material-properties-expression-inputs-or-instance-overrides");
const TCHAR* const ScopeNiagara = TEXT("selected-authored-niagara-reflection-sections-and-reachable-objects");

// Capability announcements. Only this file knows the wire strings.
const TCHAR* const CapabilityInspect = TEXT("inspect");
const TCHAR* const CapabilityReadEditorMemory = TEXT("read_editor_memory");
const TCHAR* const CapabilityNiagaraInspect = TEXT("niagara_inspect_v1");
const TCHAR* const CapabilityNiagaraSelective = TEXT("niagara_selective_v1");
const TCHAR* const CapabilityBlueprintDefaults = TEXT("blueprint_defaults_v1");
const TCHAR* const CapabilityDataAssets = TEXT("data_assets_v1");
const TCHAR* const CapabilityMaterialInspect = TEXT("material_inspect_v1");
const TCHAR* const CapabilityMemberNameFilter = TEXT("member_name_filter");
const TCHAR* const CapabilityAnimations = TEXT("animations");
const TCHAR* const CapabilityInheritedContracts = TEXT("inherited_contracts");
const TCHAR* const CapabilityGraphNodeIdentity = TEXT("graph_node_identity_v1");
const TCHAR* const CapabilityBlueprintGraphState = TEXT("blueprint_graph_state_v1");
const TCHAR* const CapabilityBlueprintPinFlags = TEXT("blueprint_pin_flags_v1");
const TCHAR* const CapabilityBlueprintPinDefaultFlags = TEXT("blueprint_pin_default_flags_v1");
const TCHAR* const CapabilityBlueprintMapValueType = TEXT("blueprint_map_value_type_v1");
const TCHAR* const CapabilityBlueprintPinTypeFlags = TEXT("blueprint_pin_type_flags_v1");
const TCHAR* const CapabilityBlueprintPinMemberReference = TEXT("blueprint_pin_member_reference_v1");
const TCHAR* const CapabilityBlueprintPinTextSnapshot = TEXT("blueprint_pin_text_snapshot_v1");
const TCHAR* const CapabilityBlueprintNodeComment = TEXT("blueprint_node_comment_v1");
const TCHAR* const CapabilityBlueprintPinRawFacts = TEXT("blueprint_pin_raw_facts_v1");
const TCHAR* const CapabilityBlueprintWidgetCachedText = TEXT("blueprint_widget_cached_text_v1");
const TCHAR* const CapabilityBlueprintWidgetStoredVisibility = TEXT("blueprint_widget_stored_visibility_v1");
const TCHAR* const CapabilityBlueprintWidgetStoredEnabled = TEXT("blueprint_widget_stored_enabled_v1");
const TCHAR* const CapabilityBlueprintWidgetAnimationStructure = TEXT("blueprint_widget_animation_structure_v1");
const TCHAR* const CapabilityBlueprintGraphNodeSlots = TEXT("blueprint_graph_node_slots_v1");
const TCHAR* const CapabilityBlueprintNodeUserEnabled = TEXT("blueprint_node_user_enabled_v1");
const TCHAR* const CapabilityLoadIfNeeded = TEXT("load_if_needed_v1");
const TCHAR* const CapabilityBlueprintEdit = TEXT("blueprint_edit_v1");
const TCHAR* const CapabilityIntDefaultEdit = TEXT("blueprint_int_default_edit_v1");
const TCHAR* const CapabilityBoolDefaultEdit = TEXT("blueprint_bool_default_edit_v1");
const TCHAR* const CapabilityFloatDefaultEdit = TEXT("blueprint_float_default_edit_v1");
const TCHAR* const CapabilityWidgetTreeEdit = TEXT("widget_tree_edit_v1");
const TCHAR* const CapabilityWidgetClickEvent = TEXT("widget_click_event_v1");

// Limitations are wire payload: they must stay byte-identical to the legacy receipts.
const TCHAR* const DataLimitationReflectedOnly = TEXT("Reflected instance or ordinary DataTable rows only; custom DataTable subclasses are rejected. Loading may run Unreal initialization; no explicit compile, save, spawn or CDO creation.");
const TCHAR* const DataLimitationOmissions = TEXT("Object and soft references are paths only and are not resolved; unsupported, transient, delegate and text values are explicitly omitted. Recursive value cycles are explicitly omitted; maps and sets have no stable ordering.");

const TCHAR* const MaterialLimitationLocalOnly = TEXT("Only authored local data and references are read; parent materials and material functions are not traversed, and inherited or effective values are not resolved. Static entries with bOverride=false are not applied.");
const TCHAR* const MaterialLimitationSelectedProperties = TEXT("Ordinary material and expression properties are selected by requested_field_sets. Relationship inputs retain native domain semantics; this is not a complete graph reconstruction. Inputs are reflected direct fields plus CustomInput and FunctionExpressionInput containers, not virtual input enumeration; unsupported values and recursive value cycles are explicitly omitted. Loading may run Unreal initialization and shader work; no explicit compile or save.");

const TCHAR* const NiagaraLimitationSnapshot = TEXT("Authored reflected snapshot only; not evaluated stack ordering, resolved defaults, compiled shader/HLSL or live particle simulation.");
const TCHAR* const NiagaraLimitationSections = TEXT("Only requested sections are traversed for content. Object paths select reachable emitters/scripts, never arbitrary loaded objects; emitter selections include their child scripts, renderers and graphs. Root system metadata is independent of object selection.");
const TCHAR* const NiagaraLimitationVersions = TEXT("All resident script versions are identified separately when selected; called scripts are references, not recursively expanded.");
const TCHAR* const NiagaraLimitationRawBytes = TEXT("Raw parameter bytes and type-handle resolution are not decoded. Renderer fields are an intentional selection; unavailable_fields marks absent properties and omitted markers mark unsupported values.");
const TCHAR* const NiagaraLimitationLoading = TEXT("Loading may run engine PostLoad and dependency initialization; this reader never explicitly compiles, saves, modifies or invokes asset functions.");

const TCHAR* const DefaultsLimitationSnapshot = TEXT("Existing generated-class/CDO snapshot only; missing CDO is not constructed. No actor spawn, construction script, compile or save. Dirty/error Blueprint status may mean authored edits are not reflected.");
const TCHAR* const DefaultsLimitationComparison = TEXT("Value difference from immediate parent is not proof of an explicit override. Override records are reported separately; SCS templates resolve existing enabled handler records without preload.");
const TCHAR* const DefaultsLimitationValues = TEXT("Eligible reflected properties only: transient/deprecated/delegate skipped, nonhard references not resolved, unsupported values and recursive value cycles explicitly omitted; object references never recursively expanded. Comparisons use reflected serialized values, not engine deep equality.");
const TCHAR* const DefaultsLimitationScope = TEXT("SCS tree uses stored roots/children; orphan nodes and runtime Construction Script components are excluded. CDO default subobjects are existing directly-owned components, not spawned actor instances. Unmatched filters mean not encountered within the examined scope; class or resolution cycles classify remaining names as unexamined.");

const TArray<const TCHAR*>& BlueprintCapabilities()
{
    static const TArray<const TCHAR*> Caps = {
        CapabilityBlueprintDefaults,
        CapabilityDataAssets,
        CapabilityMaterialInspect,
        CapabilityMemberNameFilter,
        CapabilityAnimations,
        CapabilityInheritedContracts,
        CapabilityGraphNodeIdentity,
        CapabilityLoadIfNeeded,
    };
    return Caps;
}

void FillBlueprintContract(FViewContract& Out, const TCHAR* Scope, bool bCompleteAlwaysTrue)
{
    Out.ReportVersion = ReportVersionBlueprint;
    Out.Capabilities = BlueprintCapabilities();
    Out.Scope = Scope;
    Out.bCompleteAlwaysTrue = bCompleteAlwaysTrue;
    Out.Limitations.Reset();
}
}

bool FindViewContract(const FString& Operation, const FString& View, FViewContract& Out)
{
    Out = FViewContract();
    if (Operation == TEXT("status"))
    {
        Out.ReportVersion = ReportVersionBlueprint;
        Out.Capabilities = StatusCapabilities();
        Out.Scope = nullptr;
        Out.bCompleteAlwaysTrue = true;
        Out.Limitations.Reset();
        return true;
    }
    if (Operation == TEXT("query"))
    {
        if (View != TEXT("query")) return false;
        Out.ReportVersion = TEXT("ue427-cpp-query-report-v1");
        Out.Capabilities = TArray<const TCHAR*>{ TEXT("cpp_query_v1") };
        Out.Scope = TEXT("approved-resident-cpp-query");
        Out.Limitations = TArray<const TCHAR*>{ TEXT("Approved native code executes synchronously inside the Editor; this is not an OS sandbox."), TEXT("Duration and cancellation checks do not preempt native execution. Domain scope and acquisition budgets remain explicit in the result.") };
        Out.bCompleteAlwaysTrue = false;
        return true;
    }
    if (Operation == TEXT("read"))
    {
        if (View != TEXT("properties")) return false;
        Out.ReportVersion = TEXT("ue427-property-report-v1");
        Out.Capabilities = TArray<const TCHAR*>{ TEXT("property_read_v1") };
        Out.Scope = TEXT("selected-resident-reflected-storage-properties");
        Out.bCompleteAlwaysTrue = false;
        Out.Limitations = TArray<const TCHAR*>{ TEXT("Resident stored reflection only. No reference resolution, object load, CDO creation, compile or save. Acquisition budgets bound depth, visited container slots and conservative encoded value bytes; metadata and omission markers add receipt overhead. StaticMesh and Registry remain disabled.") };
        return true;
    }
    if (Operation == TEXT("cached_registry_subpaths"))
    {
        if (View != TEXT("full")) return false;
        Out.ReportVersion = TEXT("ue427-registry-cached-subpaths-report-v1");
        Out.Scope = TEXT("cached-registry-strict-subpaths");
        Out.bCompleteAlwaysTrue = true;
        Out.Limitations = TArray<const TCHAR*>{ TEXT("In-memory cached AssetRegistry paths snapshot only; no scan, wait or asset load. Does not establish physical directories or disk assets; unknown paths return empty.") };
        return true;
    }
    if (Operation == TEXT("discover_registry"))
    {
        if (View != TEXT("full")) return false;
        Out.ReportVersion = TEXT("ue427-registry-discovery-report-v1");
        Out.Scope = TEXT("disk-asset-registry-assets-under-package-path");
        Out.bCompleteAlwaysTrue = true;
        Out.Limitations = TArray<const TCHAR*>{ TEXT("On-disk AssetRegistry entries only; no scan, wait, asset load, compile or save. Unknown paths may return an empty list; physical directory existence is not established."), TEXT("Selected tags are converted from TagsAndValues using AsString and may be culture-dependent, large or sensitive. Null means absent from TagsAndValues, not necessarily absent from the asset. UE extracts AssetBundleData into typed bundle data, which is not exported.") };
        return true;
    }
    if (Operation == TEXT("edit_data_table"))
    {
        if (View != TEXT("full")) return false;
        Out.Capabilities = TArray<const TCHAR*>{ TEXT("datatable_scalar_edit_v1") };
        return true;
    }
    if (Operation == TEXT("edit_blueprint"))
    {
        if (View != TEXT("full")) return false;
        Out.Capabilities = TArray<const TCHAR*>{ CapabilityBlueprintEdit, CapabilityIntDefaultEdit, CapabilityBoolDefaultEdit, CapabilityFloatDefaultEdit, CapabilityWidgetTreeEdit, CapabilityWidgetClickEvent };
        return true;
    }
    if (Operation == TEXT("inspect_niagara"))
    {
        if (View != TEXT("full")) return false;
        Out.ReportVersion = ReportVersionNiagara;
        Out.Capabilities = TArray<const TCHAR*>{ CapabilityNiagaraInspect, CapabilityNiagaraSelective, CapabilityLoadIfNeeded };
        Out.Scope = ScopeNiagara;
        Out.bCompleteAlwaysTrue = false;
        Out.Limitations = TArray<const TCHAR*>{ NiagaraLimitationSnapshot, NiagaraLimitationSections, NiagaraLimitationVersions, NiagaraLimitationRawBytes, NiagaraLimitationLoading };
        return true;
    }
    if (Operation == TEXT("inspect"))
    {
        if (View == TEXT("registry"))
        {
            Out.ReportVersion = TEXT("ue427-registry-report-v1");

            Out.Scope = TEXT("on-disk-registry-single-package-assets-and-direct-package-dependencies-referencers");
            Out.bCompleteAlwaysTrue = true;
            Out.Limitations = TArray<const TCHAR*>{ TEXT("On-disk AssetRegistry metadata only; may be stale relative to unsaved objects. No asset loading, scan, compile or save. Package dependencies and referencers are direct, all hard/soft categories; no transitive closure, searchable-name or management dependencies. Query availability is reported separately from empty results. Detailed edges retain each property combination without OR. Hard means target must load before source finishes loading (otherwise soft); game means needed in game (otherwise editor-only); build means target fields are used when cooking the source. Incoming flags describe the referencer-to-package edge. Separate name and detailed queries can observe different snapshots; availability or package projection disagreement rejects the report."), TEXT("Tags are the existing FAssetData TagsAndValues, converted with UE AsString; they are not raw bytes and text may depend on culture. UE extracts the special AssetBundleData key into TaggedAssetBundles, which is not in TagsAndValues; typed bundle data is not exported. Values may be large or sensitive. Completeness is limited to the registry snapshot and does not imply all asset properties are indexed."), TEXT("Package flags and ordered chunk IDs are FAssetData registry metadata, not final cooked platform chunk assignments."), TEXT("Package disk_size is the FAssetPackageData registry snapshot as a decimal int64 string, not a live filesystem size; Negative values are retained without interpretation. Null means no package data record.") };
            return true;
        }
        if (View == TEXT("data"))
        {
            Out.ReportVersion = ReportVersionData;
            Out.Capabilities = TArray<const TCHAR*>{ CapabilityDataAssets, CapabilityLoadIfNeeded };
            Out.Scope = ScopeData;
            Out.bCompleteAlwaysTrue = true;
            Out.Limitations = TArray<const TCHAR*>{ DataLimitationReflectedOnly, DataLimitationOmissions };
            return true;
        }
        if (View == TEXT("world"))
        {
            Out.ReportVersion = TEXT("ue427-world-report-v1");
            Out.Capabilities = TArray<const TCHAR*>{ TEXT("editor_world_v1"), TEXT("editor_world_components_v1"), TEXT("editor_world_component_state_v1"), TEXT("editor_world_scene_visibility_v1"), TEXT("editor_world_scene_flags_v1"), TEXT("editor_world_relative_transform_v1"), TEXT("editor_world_static_mesh_v1"), TEXT("editor_world_actor_hidden_v1"), TEXT("editor_world_object_tags_v1"), TEXT("editor_world_actor_owner_v1"), TEXT("world_actor_folder_v1"), TEXT("world_actor_layers_v1"), TEXT("world_actor_collision_flag_v1"), TEXT("world_actor_editor_only_flag_v1"), TEXT("world_primitive_shadow_v1"), TEXT("world_primitive_render_pass_v1"), TEXT("world_primitive_custom_depth_v1"), TEXT("world_primitive_owner_visibility_v1"), TEXT("world_primitive_draw_distance_v1"), TEXT("world_primitive_decals_v1"), TEXT("world_primitive_collision_v1"), TEXT("world_primitive_object_type_v1"), TEXT("world_primitive_responses_v1"), TEXT("world_primitive_notify_collision_v1"), TEXT("world_primitive_body_physics_v1"), TEXT("editor_world_streaming_v1"), TEXT("editor_world_streaming_state_v1") };
            Out.Scope = TEXT("current-editor-world-attached-levels-streaming-levels-valid-actors-owned-components-and-cached-world-transforms");
            Out.bCompleteAlwaysTrue = true;
            Out.Limitations = TArray<const TCHAR*>{ TEXT("Static mesh material slots and component material overrides are not reported; absence does not mean empty."), TEXT("Existing Editor world GetLevels members and ordered GetStreamingLevels entries only; loaded streaming levels need not be attached. Streaming asset paths are not resolved or loaded; desired load and visibility states are not evaluated. Streaming current_state and visibility flags are raw ULevelStreaming snapshots, not final rendering visibility or loading intent; level_transform is the stored configuration. Includes valid non-CDO actors and their valid non-CDO owned components, including unregistered components; excludes uninstantiated templates. No load, spawn, labels, registration, component update, construction scripts, compile or save. Actor transform is cached root world translation/quaternion/scale; actors without roots use identity. Scene world transforms are stored ComponentToWorld values, possibly stale or uninitialized, never recomputed. Relative transforms are raw SceneComponent location, rotator and scale fields; absolute flags or an unattached root mean these are not necessarily local transforms. Attachment parent paths may refer outside the reported actors or levels; no recursive expansion or socket evaluation. Inconsistent root/ownership or invalid attachment parents reject this snapshot as invalid_world_state, which may be transient and does not diagnose asset corruption. Paths are snapshot identities, not durable mutation tokens."), TEXT("Primitive shadow, render pass, custom depth, owner visibility and draw distance fields are raw UPrimitiveComponent values, not effective shadow, culling, view, proxy, or rendering results."), TEXT("Primitive collision mode, object type, responses and notify flag describe base BodyInstance configuration; they do not include shape overrides or establish final collision or events. Primitive body physics flags are raw base BodyInstance values, not running physics, weld or per-bone state."), TEXT("Scene visible_flag and hidden_in_game are raw USceneComponent flags; parent, Actor, subclass and final rendering visibility are not evaluated."), TEXT("Actor hidden_in_game, hidden_in_editor_at_startup and hidden_in_editor are the IsHidden, IsHiddenEdAtStartup and IsHiddenEd snapshots respectively, not final visibility; component, viewport, rendering and other visibility factors are not evaluated."), TEXT("Actor Tags and owned component ComponentTags are raw ordered FName arrays, not GameplayTags or a project-wide search; NAME_None is null."), TEXT("Actor is_editor_only_actor is the raw bIsEditorOnlyActor flag; it does not evaluate virtual IsEditorOnly or predict final cook results.") };
            return true;
        }
        if (View == TEXT("material"))
        {
            Out.ReportVersion = ReportVersionMaterial;
            Out.Capabilities = TArray<const TCHAR*>{ CapabilityMaterialInspect, CapabilityLoadIfNeeded };
            Out.Scope = ScopeMaterial;
            Out.bCompleteAlwaysTrue = false;
            Out.Limitations = TArray<const TCHAR*>{ MaterialLimitationLocalOnly, MaterialLimitationSelectedProperties };
            return true;
        }
        if (View == TEXT("defaults"))
        {
            FillBlueprintContract(Out, ScopeBlueprintDefaults, true);
            Out.Limitations = TArray<const TCHAR*>{ DefaultsLimitationSnapshot, DefaultsLimitationComparison, DefaultsLimitationValues, DefaultsLimitationScope };
            return true;
        }
        if (View == TEXT("functions"))
        {
            FillBlueprintContract(Out, ScopeBlueprintFunctions, true);
            return true;
        }
        if (View == TEXT("full"))
        {
            FillBlueprintContract(Out, ScopeBlueprintFull, true);
            Out.Capabilities.Add(CapabilityBlueprintGraphState);
            Out.Capabilities.Add(CapabilityBlueprintPinFlags);
            Out.Capabilities.Add(CapabilityBlueprintPinDefaultFlags);
            Out.Capabilities.Add(CapabilityBlueprintMapValueType);
            Out.Capabilities.Add(CapabilityBlueprintPinTypeFlags);
            Out.Capabilities.Add(CapabilityBlueprintPinMemberReference);
            Out.Capabilities.Add(CapabilityBlueprintPinTextSnapshot);
            Out.Capabilities.Add(CapabilityBlueprintNodeComment);
            Out.Capabilities.Add(CapabilityBlueprintNodeUserEnabled);
            Out.Capabilities.Add(CapabilityBlueprintPinRawFacts);
            Out.Capabilities.Add(CapabilityBlueprintGraphNodeSlots);
            Out.Capabilities.Add(CapabilityBlueprintWidgetCachedText);
            Out.Capabilities.Add(CapabilityBlueprintWidgetStoredVisibility);
            Out.Capabilities.Add(CapabilityBlueprintWidgetStoredEnabled);
            Out.Capabilities.Add(CapabilityBlueprintWidgetAnimationStructure);
            Out.Limitations.Add(TEXT("stored_is_enabled is the asset WidgetTree property, not Slate, binding output, parent inheritance or effective interaction."));
            Out.Limitations.Add(TEXT("stored_visibility is the asset WidgetTree property, not Slate, binding output or effective visibility."));
            Out.Limitations.Add(TEXT("TextBlock cached_display_text is the asset WidgetTree FText cached display string, not source text, current-culture rebuilt text, Slate text or binding output. String-table references are omitted without resolution, even when resident."));
            return true;
        }
        return false;
    }
    return false;
}

TArray<const TCHAR*> StatusCapabilities()
{
    return TArray<const TCHAR*>{ TEXT("runtime_identity_v1"), TEXT("cpp_query_v1"), TEXT("native_action_v1"), TEXT("asset_index_search_v1"), TEXT("blueprint_create_v3"), TEXT("blueprint_batch_v4"), TEXT("blueprint_unlua_bind_v1"), TEXT("blueprint_delete_nodes_v1"), TEXT("widget_set_variable_v1"), TEXT("widget_animation_playback_range_v1"), TEXT("data_batch_typed_containers_v10"), TEXT("data_structure_typed_containers_v8"), TEXT("material_structure_v4"), TEXT("material_batch_v5"), TEXT("actor_batch_v1"), TEXT("runtime_inspect_v1"), TEXT("play_control_v1"), TEXT("python_exec_v1"), TEXT("live_coding_v1"), TEXT("dirty_packages_v1"), TEXT("explicit_save_v1"), TEXT("blueprint_structure_v3"), TEXT("blueprint_graph_discovery_v2"), CapabilityBlueprintEdit, CapabilityIntDefaultEdit, CapabilityBoolDefaultEdit, CapabilityFloatDefaultEdit, CapabilityWidgetTreeEdit, CapabilityWidgetClickEvent };
}

namespace BridgeIdentity
{
const TCHAR* PluginVersion() { return PluginVersionLiteral; }
const TCHAR* ModuleName() { return ModuleNameLiteral; }
const TCHAR* BuildId() { return BuildIdLiteral; }
}
