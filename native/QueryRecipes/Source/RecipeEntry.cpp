#include "RecipeBinding.h"
#include "RecipeDispatch.h"
#include "RequestGate.h"
#include "ReceiptBuilder.h"
#include "Containers/StringConv.h"
#include "Serialization/JsonSerializer.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonWriter.h"
#include "Misc/PackageName.h"
#include "Editor.h"
#include "UObject/GarbageCollection.h"

FGateResult GateRecipeParameters(const TSharedRef<FJsonObject>&, const FString&, const FGateContext&);

extern "C" __declspec(dllexport) int UE427QueryRun(const char* InputUtf8, unsigned InputBytes,
    void* OutputContext, void (*WriteOutput)(void*, const char*, unsigned))
{
    if (!InputUtf8 || !InputBytes || InputBytes > 65536 || !WriteOutput || !IsInGameThread()) return 1;
    if (IsGarbageCollecting() || GIsSavingPackage || IsLoading() || IsAsyncLoading() || (GEditor && GEditor->PlayWorld)) return 4;
    FUTF8ToTCHAR Input(InputUtf8, static_cast<int32>(InputBytes));
    FString Text(Input.Length(), Input.Get());
    TSharedPtr<FJsonObject> Envelope;
    if (!FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(Text), Envelope) || !Envelope.IsValid()) return 1;
    const TSharedPtr<FJsonObject>* Parameters = nullptr;
    const TSharedPtr<FJsonObject>* Query = nullptr;
    if (!Envelope->TryGetObjectField(TEXT("parameters"), Parameters) || !Parameters ||
        !Envelope->TryGetObjectField(TEXT("query"), Query) || !Query) return 1;
    if ((*Query)->GetStringField(TEXT("recipeId")) != UE427_RECIPE_ID || (*Query)->GetStringField(TEXT("queryHash")) != UE427_QUERY_HASH) return 1;
    FString Op, View;
    if (!(*Parameters)->TryGetStringField(TEXT("operation"), Op) || Op != UE427_RECIPE_OPERATION ||
        !(*Parameters)->TryGetStringField(TEXT("view"), View) || View != UE427_RECIPE_VIEW) return 1;
    const TSharedRef<FJsonObject> Body = MakeShared<FJsonObject>();
    Body->Values = (*Parameters)->Values;
    for (const TCHAR* Key : { TEXT("schema"), TEXT("project"), TEXT("session"), TEXT("request_id"), TEXT("asset") })
    {
        FString Value;
        if (!Envelope->TryGetStringField(Key, Value)) return 1;
        Body->SetStringField(Key, Value);
    }
    if (Body->HasField(TEXT("load_if_needed"))) { bool Load = true; if (!Body->TryGetBoolField(TEXT("load_if_needed"), Load) || Load) return 1; }
    Body->SetBoolField(TEXT("load_if_needed"), false);
    FString Asset;
    if (!Body->TryGetStringField(TEXT("asset"), Asset) || !FPackageName::IsValidLongPackageName(Asset, View == TEXT("world"))) return 1;
    FGateContext Context;
    Context.ProjectFile = Body->GetStringField(TEXT("project"));
    Context.Session = Body->GetStringField(TEXT("session"));
    const FString Id = Body->GetStringField(TEXT("request_id"));
    FGateResult Parsed = GateRecipeParameters(Body, Id, Context);
    if (!Parsed.bAccepted) return 1;
    FReceiptBuilder Receipt(Context.Session, Context.ProjectFile);
    Receipt.Begin(Id, TEXT("error"));
    Receipt.Get()->SetStringField(TEXT("operation"), Op);
    Receipt.Get()->SetStringField(TEXT("view"), View);
    Receipt.Get()->SetStringField(TEXT("asset"), Asset);
    Receipt.Get()->SetStringField(TEXT("build_id"), BridgeIdentity::BuildId());
    DispatchRecipeRequest(Parsed.Request, Receipt);
    FString Output;
    if (!FJsonSerializer::Serialize(Receipt.Get(), TJsonWriterFactory<>::Create(&Output))) return 5;
    FTCHARToUTF8 Bytes(*Output);
    WriteOutput(OutputContext, Bytes.Get(), static_cast<unsigned>(Bytes.Length()));
    return 0;
}
