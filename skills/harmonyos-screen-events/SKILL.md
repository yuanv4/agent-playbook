---
name: harmonyos-screen-events
description: Audit and implement HarmonyOS screen-off and screen-on handling in Cocos2d-x Lua games, wiring system common events through ArkTS and NAPI/C++ into MyApp.lua. Use when a game must pause or resume audio, save state, or run other Lua logic when a phone or watch screen turns off or on.
---

# HarmonyOS Screen Events

Add only the missing parts of the screen-state event chain. Preserve the project's existing lifecycle handling and do not replace whole integration files with templates.

## Inspect the project first

1. Read applicable repository instructions.
2. Locate `MyApp.lua` with `rg --files`. Treat it as a required Cocos2d-x Lua entry:
   - If found, determine its Lua module name from its path, usually `app.MyApp`.
   - If absent, stop and report that the project needs its normal Cocos2d-x Lua `MyApp.lua`; do not invent a replacement.
3. Locate the HarmonyOS entry ability, native module entry files, native type declaration, and CMake target. Common names include:
   - `MainAbility.ts`
   - `napi_init.cpp`
   - the Cocos renderer `main.cpp`
   - `types/<native-library>/index.d.ts`
4. Search for existing implementations of `SCREEN_OFF`, `SCREEN_ON`, `onScreenOff`, `onScreenOn`, foreground/background callbacks, and audio pause/resume.
5. Identify the authoritative Lua source tree. If HarmonyOS `rawfile` is generated or mirrored, edit the source copy and use the project's sync task instead of maintaining two copies manually.

## Decide what is missing

The intended chain is:

`HarmonyOS common event → ArkTS subscriber → exported NAPI function → Cocos game-thread dispatch → MyApp.lua callback`

- If the full chain already exists, review and validate it instead of adding duplicates.
- If only part exists, fill only the missing links.
- Keep screen-state callbacks separate from app foreground/background lifecycle callbacks. They may both fire on a real device and should remain safe when repeated.
- Do not add storage, media, network, or other permissions merely to receive screen events.

For concrete patterns and compatibility notes, read [references/implementation.md](references/implementation.md).

## Required implementation properties

- Subscribe to both system events with one retained subscriber when the SDK supports it.
- Cancel the subscription when the window stage or ability is destroyed.
- Export explicit screen-off and screen-on native functions in the NAPI module and its TypeScript declaration.
- Never enter the Lua VM directly from the ArkTS/NAPI callback thread. Queue work onto the Cocos thread, preferably with `Scheduler::performFunctionInCocosThread`.
- Invoke methods on the existing `MyApp.lua` module. Add an idempotent state guard so duplicate events or an unmatched screen-on event do not resume audio unexpectedly.
- Reuse the project's actual audio API. For the common Quick-Cocos API, pause/resume music and voice. If the project has different audio/state APIs, adapt to them rather than adding unavailable calls.
- Keep diagnostic logs at each boundary so device testing can prove the whole chain.

## Validate

1. Run a Lua syntax check with the project's Lua/LuaJIT executable when available.
2. Run the project resource sync step if one exists.
3. Build the HarmonyOS HAP to compile ArkTS, NAPI declarations, and C++ together.
4. Do not install to a device unless the user requested installation.
5. For a requested device test:
   - clear old logs;
   - start filtered `hilog` capture;
   - trigger screen off and on through the device or `power-shell suspend` / `power-shell wakeup`;
   - confirm logs appear in order at the ArkTS, NAPI, Cocos-thread, and Lua layers.

Report which files changed, how the thread boundary is handled, build results, and whether real-device delivery was actually verified.
