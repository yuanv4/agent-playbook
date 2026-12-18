# Implementation reference

Use these patterns as a starting point. Adapt imports, namespaces, native library names, module paths, logging APIs, and lifecycle method signatures to the project and SDK in front of you.

## Architecture

```text
COMMON_EVENT_SCREEN_OFF / COMMON_EVENT_SCREEN_ON
                    │
                    ▼
        MainAbility commonEventManager
                    │
                    ▼
       nativeLibrary.onScreenOff / onScreenOn
                    │
                    ▼
             NAPI C++ callback
                    │
                    ▼
 Scheduler::performFunctionInCocosThread
                    │
                    ▼
       require("app.MyApp"):onScreen...
```

The Cocos-thread hop is mandatory. ArkTS common-event callbacks and the Lua VM do not share a safe execution thread.

## ArkTS subscription

Prefer one subscriber for both events and retain it as an ability field. On newer SDKs:

```ts
import { commonEventManager } from '@kit.BasicServicesKit';
import { BusinessError } from '@ohos.base';

private screenEventSubscriber: commonEventManager.CommonEventSubscriber | null = null;

private subscribeScreenEvents(): void {
  if (this.screenEventSubscriber !== null) {
    return;
  }

  const info: commonEventManager.CommonEventSubscribeInfo = {
    events: [
      commonEventManager.Support.COMMON_EVENT_SCREEN_OFF,
      commonEventManager.Support.COMMON_EVENT_SCREEN_ON,
    ]
  };

  commonEventManager.createSubscriber(info,
    (error: BusinessError, subscriber: commonEventManager.CommonEventSubscriber) => {
      if (error) {
        console.error(`[SCREEN_EVENT] create failed: ${error.code}, ${error.message}`);
        return;
      }

      this.screenEventSubscriber = subscriber;
      commonEventManager.subscribe(subscriber,
        (subscribeError: BusinessError, data: commonEventManager.CommonEventData) => {
          if (subscribeError) {
            console.error(`[SCREEN_EVENT] subscribe failed: ${subscribeError.code}`);
            return;
          }

          if (data.event === commonEventManager.Support.COMMON_EVENT_SCREEN_OFF) {
            nativeRender.onScreenOff();
          } else if (data.event === commonEventManager.Support.COMMON_EVENT_SCREEN_ON) {
            nativeRender.onScreenOn();
          }
        });
    });
}

private unsubscribeScreenEvents(): void {
  const subscriber = this.screenEventSubscriber;
  if (subscriber === null) {
    return;
  }

  this.screenEventSubscriber = null;
  commonEventManager.unsubscribe(subscriber, (error: BusinessError) => {
    if (error) {
      console.error(`[SCREEN_EVENT] unsubscribe failed: ${error.code}`);
    }
  });
}
```

Call the subscribe method after the UI content/native environment is ready. Call the unsubscribe method from the matching teardown path. If the project targets an older SDK, inspect its declarations and use the supported `@ohos.commonEventManager` import without changing the lifecycle rules.

Avoid two subscribers stored in one variable. That loses one handle and prevents reliable cleanup.

## Native TypeScript declaration

Declare top-level functions on the imported native module:

```ts
export function onScreenOff(): void;
export function onScreenOn(): void;
```

Do not incorrectly add them to an unrelated context interface unless ArkTS actually obtains them through that context object.

## NAPI exports

Use the project's existing NAPI registration style:

```cpp
void DispatchScreenEventToLua(bool screenOn);

static napi_value GetUndefined(napi_env env)
{
    napi_value result = nullptr;
    NAPI_CALL(env, napi_get_undefined(env, &result));
    return result;
}

static napi_value NAPI_onScreenOff(napi_env env, napi_callback_info info)
{
    DispatchScreenEventToLua(false);
    return GetUndefined(env);
}

static napi_value NAPI_onScreenOn(napi_env env, napi_callback_info info)
{
    DispatchScreenEventToLua(true);
    return GetUndefined(env);
}
```

Register both functions exactly once. Preserve the existing `getContext` export and native component initialization. Remove duplicate placeholder descriptors only after confirming they are truly duplicate.

## Cocos-thread dispatch

A typical Cocos2d-x 3.x implementation is:

```cpp
#include "scripting/lua-bindings/manual/CCLuaEngine.h"

void DispatchScreenEventToLua(bool screenOn)
{
    auto director = cocos2d::Director::getInstance();
    auto scheduler = director != nullptr ? director->getScheduler() : nullptr;
    if (scheduler == nullptr) {
        return;
    }

    scheduler->performFunctionInCocosThread([screenOn]() {
        auto engine = cocos2d::LuaEngine::getInstance();
        if (engine == nullptr || engine->getLuaStack() == nullptr) {
            return;
        }

        const char *luaCode = screenOn
            ? "local app = require('app.MyApp'); "
              "if app and app.onScreenOn then app:onScreenOn() end"
            : "local app = require('app.MyApp'); "
              "if app and app.onScreenOff then app:onScreenOff() end";
        engine->getLuaStack()->executeString(luaCode);
    });
}
```

Replace `app.MyApp` with the discovered module path. Log failures and return codes using the project's native logging facility.

Do not:

- call Lua directly on the NAPI callback thread;
- poll atomic flags with a scheduler entry whose target is `nullptr`;
- overwrite the renderer entry file with a sample;
- assume the Lua engine exists without checking.

## MyApp.lua callbacks

For projects using the Quick-Cocos global `audio` API:

```lua
function MyApp:onScreenOff()
    if self.screenIsOff then
        return
    end

    self.screenIsOff = true
    audio.pauseMusic()
    audio.pauseVoice()
    print("[SCREEN_EVENT] MyApp:onScreenOff")
end

function MyApp:onScreenOn()
    if not self.screenIsOff then
        return
    end

    self.screenIsOff = false
    audio.resumeMusic()
    audio.resumeVoice()
    print("[SCREEN_EVENT] MyApp:onScreenOn")
end
```

Keep these methods on the existing class and preserve its `return MyApp`. Add project-specific state saving or recovery inside these callbacks only when requested.

If foreground/background handling already pauses the same audio, repeated pause/resume calls must remain harmless. The state guard prevents a standalone or duplicate screen-on event from resuming audio when no screen-off callback was observed.

## Verification

A successful device trace should contain this sequence for both directions:

```text
[SCREEN_EVENT] SCREEN_OFF sent to Cocos
NAPI_onScreenOff
MyApp:onScreenOff
DispatchScreenEventToLua ... screenOn=0

[SCREEN_EVENT] SCREEN_ON sent to Cocos
NAPI_onScreenOn
MyApp:onScreenOn
DispatchScreenEventToLua ... screenOn=1
```

Useful commands, after replacing the target and bundle:

```powershell
hdc list targets
hdc -t <target> shell hilog -r
hdc -t <target> install -r <debug-signed.hap>
hdc -t <target> shell aa start -a MainAbility -b <bundle>
hdc -t <target> shell hilog -v time
hdc -t <target> shell power-shell suspend
hdc -t <target> shell power-shell wakeup
```

A build proves source compatibility. Only a real device trace proves that the target firmware delivers the screen common events.
