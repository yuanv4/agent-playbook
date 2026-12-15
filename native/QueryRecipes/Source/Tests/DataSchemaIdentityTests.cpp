#if WITH_DEV_AUTOMATION_TESTS
#include "DataInspection.h"
#include "Engine/DataTable.h"
#include "Engine/UserDefinedStruct.h"
#include "UserDefinedStructure/UserDefinedStructEditorData.h"
#include "Misc/AutomationTest.h"
#include "UObject/Package.h"

namespace
{
struct FDataIdentityFixture
{
    UPackage* Package = CreatePackage(*(TEXT("/Temp/BridgeDataIdentity_") + FGuid::NewGuid().ToString(EGuidFormats::Digits)));
    UUserDefinedStruct* Struct = NewObject<UUserDefinedStruct>(Package, TEXT("RowStruct"), RF_Transient);
    UUserDefinedStructEditorData* EditorData = NewObject<UUserDefinedStructEditorData>(Struct, TEXT("EditorData"), RF_Transient);
    UDataTable* Table = NewObject<UDataTable>(Package, TEXT("Table"), RF_Transient);

    FDataIdentityFixture()
    {
        Struct->EditorData = EditorData;
        Struct->Guid = FGuid::NewGuid();
        Struct->Status = UDSS_UpToDate;
        Table->RowStruct = Struct;
    }

    bool Inspect(TArray<FString> Filter, TSharedRef<FJsonObject>& Out)
    {
        FResolvedAsset Resolved;
        Resolved.Asset = Table;
        bool bPartial = false;
        FString Error;
        return InspectDataAsset(Resolved, Filter, {}, Out, bPartial, Error);
    }

    void AddDescription(const TCHAR* Name, FGuid Guid)
    {
        FStructVariableDescription Description;
        Description.VarName = FName(Name);
        Description.VarGuid = Guid;
        EditorData->VariablesDescriptions.Add(Description);
    }

    void AddProperty(const TCHAR* Name)
    {
        FIntProperty* Property = new FIntProperty(Struct, FName(Name), RF_Public);
        Property->SetPropertyFlags(CPF_Transient);
        Struct->AddCppProperty(Property);
        Struct->StaticLink(true);
    }

    void AddField(const TCHAR* Name, FGuid Guid)
    {
        AddDescription(Name, Guid);
        AddProperty(Name);
    }

    bool InspectIdentity(TArray<FString> Filter, TSharedPtr<FJsonObject>& Identity)
    {
        TSharedRef<FJsonObject> Out = MakeShared<FJsonObject>();
        if (!Inspect(Filter, Out)) return false;
        Identity = Out->GetObjectField(TEXT("data"))->GetObjectField(TEXT("schema_identity"));
        return true;
    }

    void ResetDescriptions()
    {
        EditorData->VariablesDescriptions.Reset();
    }
};
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDataSchemaIdentityTest, "UE427EditorBridge.Data.SchemaIdentity", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FDataSchemaIdentityTest::RunTest(const FString& Parameters)
{
    FDataIdentityFixture Fixture;
    const FGuid A(0x11111111, 0x11111111, 0x11111111, 0x11111111);
    const FGuid B(0x22222222, 0x22222222, 0x22222222, 0x22222222);
    Fixture.AddField(TEXT("Alpha"), A);
    Fixture.AddField(TEXT("Beta"), B);
    TSharedRef<FJsonObject> Out = MakeShared<FJsonObject>();
    TestTrue(TEXT("normal UDS table inspection"), Fixture.Inspect({}, Out));
    const TSharedPtr<FJsonObject> Data = Out->GetObjectField(TEXT("data"));
    const TSharedPtr<FJsonObject> Identity = Data->GetObjectField(TEXT("schema_identity"));
    TestTrue(TEXT("normal identity valid"), Identity->GetBoolField(TEXT("identity_valid")));
    TestEqual(TEXT("GUID is lower-case digits"), Identity->GetStringField(TEXT("struct_guid")), Fixture.Struct->Guid.ToString(EGuidFormats::Digits).ToLower());
    TestEqual(TEXT("all fields reported"), Identity->GetArrayField(TEXT("fields")).Num(), 2);
    const TArray<TSharedPtr<FJsonValue>>& NormalFields = Identity->GetArrayField(TEXT("fields"));
    TSharedPtr<FJsonObject> AlphaField, BetaField;
    for (const TSharedPtr<FJsonValue>& Value : NormalFields)
    {
        const TSharedPtr<FJsonObject> Field = Value->AsObject();
        if (Field->GetStringField(TEXT("name")) == TEXT("Alpha")) AlphaField = Field;
        else if (Field->GetStringField(TEXT("name")) == TEXT("Beta")) BetaField = Field;
    }
    TestNotNull(TEXT("Alpha identity field exists"), AlphaField.Get());
    TestNotNull(TEXT("Beta identity field exists"), BetaField.Get());
    if (AlphaField.IsValid())
    {
        TestEqual(TEXT("Alpha maps to exact literal GUID"), AlphaField->GetStringField(TEXT("guid")), FString(TEXT("11111111111111111111111111111111")));
        TestTrue(TEXT("Alpha field identity valid"), AlphaField->GetBoolField(TEXT("identity_valid")));
    }
    if (BetaField.IsValid())
    {
        TestEqual(TEXT("Beta maps to exact literal GUID"), BetaField->GetStringField(TEXT("guid")), FString(TEXT("22222222222222222222222222222222")));
        TestTrue(TEXT("Beta field identity valid"), BetaField->GetBoolField(TEXT("identity_valid")));
    }

    TSharedRef<FJsonObject> Filtered = MakeShared<FJsonObject>();
    TestTrue(TEXT("filtered inspection"), Fixture.Inspect({ TEXT("Alpha") }, Filtered));
    const TArray<TSharedPtr<FJsonValue>>& FilteredFields = Filtered->GetObjectField(TEXT("data"))->GetObjectField(TEXT("schema_identity"))->GetArrayField(TEXT("fields"));
    TestEqual(TEXT("identity follows property filter"), FilteredFields.Num(), 1);
    TestEqual(TEXT("filtered identity field"), FilteredFields[0]->AsObject()->GetStringField(TEXT("name")), FString(TEXT("Alpha")));

    Fixture.EditorData->VariablesDescriptions[1].VarGuid = A;
    TSharedRef<FJsonObject> Duplicate = MakeShared<FJsonObject>();
    TestTrue(TEXT("duplicate GUID is safe to inspect"), Fixture.Inspect({ TEXT("Alpha") }, Duplicate));
    TestFalse(TEXT("duplicate detected across unfiltered fields"), Duplicate->GetObjectField(TEXT("data"))->GetObjectField(TEXT("schema_identity"))->GetBoolField(TEXT("identity_valid")));

    TSharedPtr<FJsonObject> IdentityCase;
    Fixture.Struct->EditorData = nullptr;
    TestTrue(TEXT("missing EditorData inspects"), Fixture.InspectIdentity({}, IdentityCase));
    TestFalse(TEXT("missing EditorData invalid"), IdentityCase->GetBoolField(TEXT("identity_valid")));
    Fixture.Struct->EditorData = Fixture.EditorData;
    Fixture.Struct->Guid.Invalidate();
    TestTrue(TEXT("invalid struct GUID inspects"), Fixture.InspectIdentity({}, IdentityCase));
    TestFalse(TEXT("invalid struct GUID invalidates identity"), IdentityCase->GetBoolField(TEXT("identity_valid")));
    Fixture.Struct->Guid = FGuid::NewGuid();
    Fixture.Struct->Status = UDSS_Dirty;
    TestTrue(TEXT("dirty struct inspects"), Fixture.InspectIdentity({}, IdentityCase));
    TestFalse(TEXT("dirty struct invalidates identity"), IdentityCase->GetBoolField(TEXT("identity_valid")));
    Fixture.Struct->Status = UDSS_UpToDate;

    Fixture.ResetDescriptions();
    Fixture.AddDescription(TEXT("Alpha"), A);
    Fixture.AddDescription(TEXT("Alpha"), B);
    TSharedRef<FJsonObject> DuplicateName = MakeShared<FJsonObject>();
    TestTrue(TEXT("duplicate field names inspect"), Fixture.Inspect({}, DuplicateName));
    TestFalse(TEXT("duplicate names invalidate identity"), DuplicateName->GetObjectField(TEXT("data"))->GetObjectField(TEXT("schema_identity"))->GetBoolField(TEXT("identity_valid")));

    Fixture.ResetDescriptions();
    Fixture.AddDescription(TEXT("Alpha"), A);
    TSharedRef<FJsonObject> MissingDescription = MakeShared<FJsonObject>();
    TestTrue(TEXT("missing field description inspects"), Fixture.Inspect({}, MissingDescription));
    TestFalse(TEXT("missing field description invalidates identity"), MissingDescription->GetObjectField(TEXT("data"))->GetObjectField(TEXT("schema_identity"))->GetBoolField(TEXT("identity_valid")));
    bool bMissingBetaIdentityValid = true;
    for (const TSharedPtr<FJsonValue>& Value : MissingDescription->GetObjectField(TEXT("data"))->GetObjectField(TEXT("schema_identity"))->GetArrayField(TEXT("fields")))
    {
        const TSharedPtr<FJsonObject> Field = Value->AsObject();
        if (Field->GetStringField(TEXT("name")) == TEXT("Beta")) bMissingBetaIdentityValid = Field->GetBoolField(TEXT("identity_valid"));
    }
    TestFalse(TEXT("missing Beta description has invalid identity"), bMissingBetaIdentityValid);

    Fixture.ResetDescriptions();
    Fixture.AddDescription(TEXT("Alpha"), A);
    Fixture.AddDescription(TEXT("Beta"), B);
    Fixture.AddDescription(TEXT("Orphan"), FGuid::NewGuid());
    TSharedRef<FJsonObject> ExtraDescription = MakeShared<FJsonObject>();
    TestTrue(TEXT("extra field description inspects"), Fixture.Inspect({}, ExtraDescription));
    TestFalse(TEXT("extra description invalidates identity"), ExtraDescription->GetObjectField(TEXT("data"))->GetObjectField(TEXT("schema_identity"))->GetBoolField(TEXT("identity_valid")));

    Fixture.ResetDescriptions();
    Fixture.AddDescription(TEXT("Alpha"), A);
    Fixture.AddDescription(TEXT("Beta"), A);
    TSharedPtr<FJsonObject> FilterHidden;
    TestTrue(TEXT("filtered hidden duplicate inspection"), Fixture.InspectIdentity({ TEXT("Alpha") }, FilterHidden));
    TestFalse(TEXT("filtered-out duplicate still invalidates overall identity"), FilterHidden->GetBoolField(TEXT("identity_valid")));
    bool bVisibleAlphaValid = true;
    for (const TSharedPtr<FJsonValue>& Value : FilterHidden->GetArrayField(TEXT("fields")))
    {
        const TSharedPtr<FJsonObject> Field = Value->AsObject();
        if (Field->GetStringField(TEXT("name")) == TEXT("Alpha")) bVisibleAlphaValid = Field->GetBoolField(TEXT("identity_valid"));
    }
    TestFalse(TEXT("visible Alpha is invalid when hidden duplicate exists"), bVisibleAlphaValid);

    Fixture.Struct->EditorData = UObject::StaticClass();
    TSharedRef<FJsonObject> BadEditorData = MakeShared<FJsonObject>();
    TestTrue(TEXT("wrong EditorData class does not assert"), Fixture.Inspect({}, BadEditorData));
    TestFalse(TEXT("wrong EditorData class invalidates identity"), BadEditorData->GetObjectField(TEXT("data"))->GetObjectField(TEXT("schema_identity"))->GetBoolField(TEXT("identity_valid")));

    TSharedRef<FJsonObject> NativeOut = MakeShared<FJsonObject>();
    UDataTable* NativeTable = NewObject<UDataTable>(Fixture.Package, TEXT("NativeTable"), RF_Transient);
    NativeTable->RowStruct = TBaseStructure<FVector>::Get();
    FResolvedAsset NativeResolved; NativeResolved.Asset = NativeTable;
    bool bPartial = false; FString Error;
    TestTrue(TEXT("native struct inspection"), InspectDataAsset(NativeResolved, {}, {}, NativeOut, bPartial, Error));
    const TSharedPtr<FJsonObject> NativeIdentity = NativeOut->GetObjectField(TEXT("data"))->GetObjectField(TEXT("schema_identity"));
    TestFalse(TEXT("native struct is not UDS"), NativeIdentity->GetBoolField(TEXT("is_user_defined_struct")));
    TestFalse(TEXT("native struct identity unavailable"), NativeIdentity->GetBoolField(TEXT("identity_valid")));
    return true;
}
#endif
