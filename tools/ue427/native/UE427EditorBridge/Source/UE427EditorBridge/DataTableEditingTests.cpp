#if WITH_DEV_AUTOMATION_TESTS
#include "DataTableEditing.h"
#include "ComponentScalar.h"
#include "Dispatcher.h"
#include "RequestGate.h"
#include "ReceiptBuilder.h"
#include "ViewContract.h"
#include "DataTableEditorUtils.h"
#include "EdGraphSchema_K2.h"
#include "Engine/DataTable.h"
#include "Engine/UserDefinedStruct.h"
#include "Editor.h"
#include "Editor/TransBuffer.h"
#include "ScopedTransaction.h"
#include "Kismet2/StructureEditorUtils.h"
#include "UserDefinedStructure/UserDefinedStructEditorData.h"
#include "Misc/AutomationTest.h"
#include "Misc/ScopeExit.h"
#include "UObject/Package.h"
#include "UObject/UnrealType.h"

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FScalarCaseTest, "UE427EditorBridge.Data.StringCase", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FScalarCaseTest::RunTest(const FString&)
{
    FComponentScalar Before, After;
    Before.Type = After.Type = TEXT("string");
    Before.Text = TEXT("hello");
    After.Text = TEXT("Hello");
    TestFalse(TEXT("Case-only string changes invalidate the expected value"), EqualComponentScalar(Before, After));
    Before.Type = After.Type = TEXT("name");
    TestTrue(TEXT("Names ignore case"), EqualComponentScalar(Before, After));
    return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDataTableDisabledDispatchTest, "UE427EditorBridge.Data.DisabledDispatch", EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FDataTableDisabledDispatchTest::RunTest(const FString&)
{
    FValidatedRequest Request;
    Request.Operation = TEXT("edit_data_table");
    Request.Asset = TEXT("/Game/DSHUnloadedDataTable");
    FReceiptBuilder Receipt(TEXT("test-session"), TEXT("test-project"));
    Receipt.Begin(TEXT("disabled-test"), TEXT("pending"));
    DispatchRequest(Request, Receipt);
    TestEqual(TEXT("edit is rejected by dispatcher"), Receipt.Get()->GetStringField(TEXT("error")), FString(TEXT("data_table_edit_disabled_pending_validation")));
    UPackage* StructPackage = CreatePackage(*(TEXT("/Temp/BridgeDisabledStruct_") + FGuid::NewGuid().ToString(EGuidFormats::Digits)));
    const FString TableName = TEXT("BridgeDisabledTable_") + FGuid::NewGuid().ToString(EGuidFormats::Digits);
    UPackage* TablePackage = CreatePackage(*(TEXT("/Game/") + TableName));
    UUserDefinedStruct* Struct = FStructureEditorUtils::CreateUserDefinedStruct(StructPackage, TEXT("Row"), RF_Public | RF_Standalone);
    if (!TestNotNull(TEXT("disabled struct fixture"), Struct)) return false;
    Struct->AddToRoot();
    ON_SCOPE_EXIT { Struct->RemoveFromRoot(); StructPackage->SetDirtyFlag(false); TablePackage->SetDirtyFlag(false); };
    const FEdGraphPinType IntType(UEdGraphSchema_K2::PC_Int, NAME_None, nullptr, EPinContainerType::None, false, FEdGraphTerminalType());
    if (!TestTrue(TEXT("create disabled fixture int field"), FStructureEditorUtils::AddVariable(Struct, IntType))) return false;
    FStructureEditorUtils::CompileStructure(Struct);
    const auto& Fields = FStructureEditorUtils::GetVarDesc(Struct);
    if (!TestEqual(TEXT("disabled fixture field count"), Fields.Num(), 2)) return false;
    FIntProperty* Int = FindFProperty<FIntProperty>(Struct, Fields[1].VarName);
    if (!TestNotNull(TEXT("disabled fixture int property"), Int)) return false;
    UDataTable* Table = NewObject<UDataTable>(TablePackage, *TableName, RF_Public | RF_Standalone | RF_Transactional);
    Table->AddToRoot();
    ON_SCOPE_EXIT { Table->RemoveFromRoot(); };
    Table->RowStruct = Struct;
    uint8* Row = FDataTableEditorUtils::AddRow(Table, TEXT("One"));
    uint8* Other = FDataTableEditorUtils::AddRow(Table, TEXT("Other"));
    if (!TestNotNull(TEXT("disabled fixture row"), Row) || !TestNotNull(TEXT("disabled fixture control row"), Other)) return false;
    Int->SetPropertyValue_InContainer(Row, 7);
    Int->SetPropertyValue_InContainer(Other, 99);
    Request.Asset = TablePackage->GetName();
    if (!TestTrue(TEXT("fixture table is loaded at dispatcher object path"),
        FindObject<UDataTable>(nullptr, *(Request.Asset + TEXT(".") + TableName)) == Table)) return false;
    Request.EditOperation = MakeShared<FJsonObject>();
    Request.EditOperation->SetStringField(TEXT("op"), TEXT("set_existing_row_scalar"));
    Request.EditOperation->SetStringField(TEXT("row_struct"), Struct->GetPathName());
    Request.EditOperation->SetStringField(TEXT("row_struct_guid"), Struct->Guid.ToString(EGuidFormats::Digits).ToLower());
    Request.EditOperation->SetStringField(TEXT("row_name"), TEXT("One"));
    Request.EditOperation->SetStringField(TEXT("property_name"), Fields[1].VarName.ToString());
    Request.EditOperation->SetStringField(TEXT("property_guid"), Fields[1].VarGuid.ToString(EGuidFormats::Digits).ToLower());
    Request.EditOperation->SetStringField(TEXT("expected_type"), TEXT("IntProperty"));
    Request.EditOperation->SetNumberField(TEXT("expected_value"), 7);
    Request.EditOperation->SetNumberField(TEXT("value"), 11);
    for (bool bDirty : { false, true })
    {
        TablePackage->SetDirtyFlag(bDirty);
        Request.EditOperation->SetBoolField(TEXT("expected_dirty"), bDirty);
        FReceiptBuilder LoadedReceipt(TEXT("test-session"), TEXT("test-project"));
        LoadedReceipt.Begin(TEXT("disabled-loaded-test"), TEXT("pending"));
        DispatchRequest(Request, LoadedReceipt);
        TestEqual(TEXT("loaded valid edit is disabled"), LoadedReceipt.Get()->GetStringField(TEXT("error")), FString(TEXT("data_table_edit_disabled_pending_validation")));
        TestEqual(TEXT("disabled edit preserves dirty state"), TablePackage->IsDirty(), bDirty);
        Row = Table->FindRowUnchecked(TEXT("One"));
        Other = Table->FindRowUnchecked(TEXT("Other"));
        if (!TestNotNull(TEXT("row after disabled dispatch"), Row) || !TestNotNull(TEXT("control after disabled dispatch"), Other)) return false;
        TestEqual(TEXT("disabled edit preserves row"), Int->GetPropertyValue_InContainer(Row), 7);
        TestEqual(TEXT("disabled edit preserves control row"), Int->GetPropertyValue_InContainer(Other), 99);
    }
    FValidatedRequest StatusRequest;
    StatusRequest.Operation = TEXT("status");
    FReceiptBuilder StatusReceipt(TEXT("test-session"), TEXT("test-project"));
    StatusReceipt.Begin(TEXT("disabled-status-test"), TEXT("pending"));
    DispatchRequest(StatusRequest, StatusReceipt);
    const TArray<TSharedPtr<FJsonValue>>* Capabilities = nullptr;
    if (TestTrue(TEXT("status has capabilities"), StatusReceipt.Get()->TryGetArrayField(TEXT("capabilities"), Capabilities)) && Capabilities)
        for (const auto& Capability : *Capabilities) TestFalse(TEXT("status does not advertise edit"), Capability->AsString() == TEXT("datatable_scalar_edit_v1"));
    return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FDataTableScalarEditTest, "UE427EditorBridge.Data.ScalarEdit",
    EAutomationTestFlags::EditorContext | EAutomationTestFlags::EngineFilter)
bool FDataTableScalarEditTest::RunTest(const FString&)
{
    if (!GEditor || !GEditor->Trans || GIsTransacting || GUndo || GEditor->IsTransactionActive())
    {
        AddWarning(TEXT("Skipping isolated undo test: editor transaction system unavailable or active"));
        return true;
    }
    UTransactor* OriginalTrans = GEditor->Trans;
    const bool WasRooted = OriginalTrans->IsRooted();
    if (!WasRooted) OriginalTrans->AddToRoot();
    UTransBuffer* TestTrans = NewObject<UTransBuffer>();
    TestTrans->AddToRoot();
    TestTrans->Initialize(16 * 1024 * 1024);
    GEditor->Trans = TestTrans;
    ON_SCOPE_EXIT { GEditor->Trans = OriginalTrans; TestTrans->RemoveFromRoot(); if (!WasRooted) OriginalTrans->RemoveFromRoot(); };
    UPackage* SP = CreatePackage(*(TEXT("/Temp/BridgeScalarStruct_") + FGuid::NewGuid().ToString(EGuidFormats::Digits)));
    UPackage* TP = CreatePackage(*(TEXT("/Temp/BridgeScalarTable_") + FGuid::NewGuid().ToString(EGuidFormats::Digits)));
    UUserDefinedStruct* S = FStructureEditorUtils::CreateUserDefinedStruct(SP, TEXT("Row"), RF_Public | RF_Standalone);
    if (!TestNotNull(TEXT("struct fixture"), S)) return false;
    S->AddToRoot();
    ON_SCOPE_EXIT { S->RemoveFromRoot(); SP->SetDirtyFlag(false); TP->SetDirtyFlag(false); };
    const FEdGraphPinType IntType(UEdGraphSchema_K2::PC_Int, NAME_None, nullptr, EPinContainerType::None, false, FEdGraphTerminalType());
    if (!TestTrue(TEXT("create int field"), FStructureEditorUtils::AddVariable(S, IntType))) return false;
    FStructureEditorUtils::CompileStructure(S);
    const auto& Fields = FStructureEditorUtils::GetVarDesc(S);
    if (!TestEqual(TEXT("two fixture fields"), Fields.Num(), 2)) return false;
    const FName BoolName = Fields[0].VarName, IntName = Fields[1].VarName;
    const FGuid BoolGuid = Fields[0].VarGuid, IntGuid = Fields[1].VarGuid;
    UDataTable* T = NewObject<UDataTable>(TP, TEXT("Table"), RF_Public | RF_Standalone | RF_Transactional);
    T->AddToRoot();
    ON_SCOPE_EXIT { T->RemoveFromRoot(); };
    T->RowStruct = S;
    uint8* Row = FDataTableEditorUtils::AddRow(T, TEXT("One"));
    uint8* Other = FDataTableEditorUtils::AddRow(T, TEXT("Other"));
    if (!TestNotNull(TEXT("row fixture"), Row) || !TestNotNull(TEXT("control row"), Other)) return false;
    auto* I = FindFProperty<FIntProperty>(S, IntName);
    auto* B = FindFProperty<FBoolProperty>(S, BoolName);
    if (!TestNotNull(TEXT("int field"), I) || !TestNotNull(TEXT("bool field"), B)) return false;
    I->SetPropertyValue_InContainer(Row, 7);
    I->SetPropertyValue_InContainer(Other, 99);
    B->SetPropertyValue_InContainer(Row, false);
    TP->SetDirtyFlag(false);
    auto MakeOp = [&](bool IsBool, int32 Before, int32 After)
    {
        auto Op = MakeShared<FJsonObject>();
        Op->SetStringField(TEXT("op"), TEXT("set_existing_row_scalar"));
        Op->SetBoolField(TEXT("expected_dirty"), TP->IsDirty());
        Op->SetStringField(TEXT("row_struct"), S->GetPathName());
        Op->SetStringField(TEXT("row_struct_guid"), S->Guid.ToString(EGuidFormats::Digits).ToLower());
        Op->SetStringField(TEXT("row_name"), TEXT("One"));
        Op->SetStringField(TEXT("property_name"), (IsBool ? BoolName : IntName).ToString());
        Op->SetStringField(TEXT("property_guid"), (IsBool ? BoolGuid : IntGuid).ToString(EGuidFormats::Digits).ToLower());
        Op->SetStringField(TEXT("expected_type"), IsBool ? TEXT("BoolProperty") : TEXT("IntProperty"));
        if (IsBool) { Op->SetBoolField(TEXT("expected_value"), Before != 0); Op->SetBoolField(TEXT("value"), After != 0); }
        else { Op->SetNumberField(TEXT("expected_value"), Before); Op->SetNumberField(TEXT("value"), After); }
        return Op;
    };
    FString Error;
    T->ClearFlags(RF_Transactional);
    auto Result = MakeShared<FJsonObject>();
    TestTrue(TEXT("int edit"), ApplyDataTableEdit(T, MakeOp(false, 7, 11), Result, Error));
    TestEqual(TEXT("int value"), I->GetPropertyValue_InContainer(Row), 11);
    TestEqual(TEXT("control unchanged"), I->GetPropertyValue_InContainer(Other), 99);
    const auto Success = Result->GetObjectField(TEXT("operation_result"));
    TestFalse(TEXT("ordinary table was not transactional"), Success->GetBoolField(TEXT("transactional_before")));
    TestTrue(TEXT("transactional flag set"), Success->GetBoolField(TEXT("transactional_set")));
    TestTrue(TEXT("Modify attempted"), Success->GetBoolField(TEXT("modify_attempted")));
    TestTrue(TEXT("Modify saved transaction"), Success->GetBoolField(TEXT("modify_saved_transaction")));
    TestTrue(TEXT("notification pair"), Success->GetBoolField(TEXT("notifications_completed")));
    TestTrue(TEXT("transaction started"), Success->GetBoolField(TEXT("transaction_started")));
    TestTrue(TEXT("transaction ended"), Success->GetBoolField(TEXT("transaction_ended")));
    TestTrue(TEXT("scalar write attempted"), Success->GetBoolField(TEXT("scalar_write_attempted")));
    TestTrue(TEXT("successful package dirty"), TP->IsDirty());
    TestTrue(TEXT("undo int edit"), GEditor->UndoTransaction());
    Row = T->FindRowUnchecked(TEXT("One"));
    Other = T->FindRowUnchecked(TEXT("Other"));
    if (!TestNotNull(TEXT("row after undo"), Row) || !TestNotNull(TEXT("control after undo"), Other)) return false;
    TestEqual(TEXT("undo restores int"), I->GetPropertyValue_InContainer(Row), 7);
    TestEqual(TEXT("undo preserves control"), I->GetPropertyValue_InContainer(Other), 99);
    TestTrue(TEXT("redo int edit"), GEditor->RedoTransaction());
    Row = T->FindRowUnchecked(TEXT("One"));
    Other = T->FindRowUnchecked(TEXT("Other"));
    if (!TestNotNull(TEXT("row after redo"), Row) || !TestNotNull(TEXT("control after redo"), Other)) return false;
    TestEqual(TEXT("redo restores edit"), I->GetPropertyValue_InContainer(Row), 11);
    TestEqual(TEXT("redo preserves control"), I->GetPropertyValue_InContainer(Other), 99);
    GEditor->Trans = nullptr;
    TestFalse(TEXT("missing transaction system rejected"), ApplyDataTableEdit(T, MakeOp(false, 11, 12), MakeShared<FJsonObject>(), Error));
    TestEqual(TEXT("missing transaction system error"), Error, FString(TEXT("transaction_unavailable")));
    GEditor->Trans = TestTrans;
    {
        FScopedTransaction Outer(FText::FromString(TEXT("Outer test transaction")));
        TestFalse(TEXT("active transaction rejected"), ApplyDataTableEdit(T, MakeOp(false, 11, 12), MakeShared<FJsonObject>(), Error));
        TestEqual(TEXT("active transaction error"), Error, FString(TEXT("transaction_unavailable")));
        TestEqual(TEXT("active transaction leaves value"), I->GetPropertyValue_InContainer(Row), 11);
    }
    TestTrue(TEXT("bool edit"), ApplyDataTableEdit(T, MakeOp(true, 0, 1), MakeShared<FJsonObject>(), Error));
    TestTrue(TEXT("bool value"), B->GetPropertyValue_InContainer(Row));
    auto Noop = MakeShared<FJsonObject>();
    TestTrue(TEXT("no-op"), ApplyDataTableEdit(T, MakeOp(false, 11, 11), Noop, Error));
    TestFalse(TEXT("no-op skips Modify"), Noop->GetObjectField(TEXT("operation_result"))->GetBoolField(TEXT("mutation_attempted")));
    auto Stale = MakeShared<FJsonObject>();
    TestFalse(TEXT("stale value rejected"), ApplyDataTableEdit(T, MakeOp(false, 7, 20), Stale, Error));
    TestEqual(TEXT("stale error"), Error, FString(TEXT("precondition_mismatch")));
    TestFalse(TEXT("stale has no mutation attempt"), Stale->GetObjectField(TEXT("operation_result"))->GetBoolField(TEXT("mutation_attempted")));
    auto BadDirty = MakeOp(false, 11, 20);
    BadDirty->SetBoolField(TEXT("expected_dirty"), !TP->IsDirty());
    TestFalse(TEXT("stale dirty rejected"), ApplyDataTableEdit(T, BadDirty, MakeShared<FJsonObject>(), Error));
    TestEqual(TEXT("dirty conflict code"), Error, FString(TEXT("precondition_mismatch")));
    auto BadGuid = MakeOp(false, 11, 20);
    BadGuid->SetStringField(TEXT("property_guid"), FGuid::NewGuid().ToString(EGuidFormats::Digits).ToLower());
    TestFalse(TEXT("wrong property GUID rejected"), ApplyDataTableEdit(T, BadGuid, MakeShared<FJsonObject>(), Error));
    TestEqual(TEXT("GUID conflict code"), Error, FString(TEXT("precondition_mismatch")));
    auto ModifyOp = MakeOp(false, 11, 20);
    bool Fired = false;
    const FDelegateHandle Handle = FCoreUObjectDelegates::OnObjectModified.AddLambda([&](UObject* Object)
    {
        if (Object == T && !Fired) { Fired = true; I->SetPropertyValue_InContainer(Row, 13); }
    });
    FCoreUObjectDelegates::ObjectsModifiedThisFrame.Remove(T);
    auto Conflict = MakeShared<FJsonObject>();
    const bool Accepted = ApplyDataTableEdit(T, ModifyOp, Conflict, Error);
    FCoreUObjectDelegates::OnObjectModified.Remove(Handle);
    TestTrue(TEXT("Modify callback ran"), Fired);
    TestFalse(TEXT("Modify conflict rejected"), Accepted);
    TestEqual(TEXT("Modify conflict code"), Error, FString(TEXT("precondition_changed_during_modify")));
    TestEqual(TEXT("callback value preserved"), I->GetPropertyValue_InContainer(Row), 13);
    const auto ConflictOut = Conflict->GetObjectField(TEXT("operation_result"));
    TestTrue(TEXT("Modify side effect disclosed"), ConflictOut->GetBoolField(TEXT("mutation_attempted")));
    TestTrue(TEXT("failed transaction started"), ConflictOut->GetBoolField(TEXT("transaction_started")));
    TestTrue(TEXT("failed transaction ended"), ConflictOut->GetBoolField(TEXT("transaction_ended")));
    TestFalse(TEXT("conflict before scalar write"), ConflictOut->GetBoolField(TEXT("scalar_write_attempted")));
    TestFalse(TEXT("failure does not claim unchanged"), ConflictOut->HasField(TEXT("changed")));
    {
    struct FListener : FDataTableEditorUtils::INotifyOnDataTableChanged
    {
        UDataTable* Table; FIntProperty* Int; uint8* Row; int32 Pre = 0, Post = 0;
        FListener(UDataTable* InTable, FIntProperty* InInt, uint8* InRow) : Table(InTable), Int(InInt), Row(InRow) {}
        void PreChange(const UDataTable* Changed, FDataTableEditorUtils::EDataTableChangeInfo Info) override
        {
            if (Changed == Table && Info == FDataTableEditorUtils::EDataTableChangeInfo::RowData) { ++Pre; Int->SetPropertyValue_InContainer(Row, 17); }
        }
        void PostChange(const UDataTable* Changed, FDataTableEditorUtils::EDataTableChangeInfo Info) override
        {
            if (Changed == Table && Info == FDataTableEditorUtils::EDataTableChangeInfo::RowData) ++Post;
        }
    } Listener(T, I, Row);
    auto PreConflict = MakeShared<FJsonObject>();
    TestFalse(TEXT("Pre callback conflict rejected"), ApplyDataTableEdit(T, MakeOp(false, 13, 20), PreConflict, Error));
    TestEqual(TEXT("Pre conflict code"), Error, FString(TEXT("precondition_changed_during_pre")));
    TestEqual(TEXT("one pre"), Listener.Pre, 1);
    TestEqual(TEXT("one matching post"), Listener.Post, 1);
    TestEqual(TEXT("listener value retained"), I->GetPropertyValue_InContainer(Row), 17);
    TestTrue(TEXT("notification pair disclosed"), PreConflict->GetObjectField(TEXT("operation_result"))->GetBoolField(TEXT("notifications_completed")));
    }
    {
    struct FDirtyListener : FDataTableEditorUtils::INotifyOnDataTableChanged
    {
        UDataTable* Table; UPackage* Package; bool Fired = false;
        FDirtyListener(UDataTable* InTable, UPackage* InPackage) : Table(InTable), Package(InPackage) {}
        void PreChange(const UDataTable*, FDataTableEditorUtils::EDataTableChangeInfo) override {}
        void PostChange(const UDataTable* Changed, FDataTableEditorUtils::EDataTableChangeInfo Info) override
        {
            if (Changed == Table && Info == FDataTableEditorUtils::EDataTableChangeInfo::RowData) { Fired = true; Package->SetDirtyFlag(false); }
        }
    } Listener(T, TP);
    auto DirtyConflict = MakeShared<FJsonObject>();
    TestFalse(TEXT("post callback clears dirty and rejects success"), ApplyDataTableEdit(T, MakeOp(false, 17, 21), DirtyConflict, Error));
    TestTrue(TEXT("dirty callback ran"), Listener.Fired);
    TestEqual(TEXT("dirty postcondition error"), Error, FString(TEXT("postcondition_mismatch")));
    TestEqual(TEXT("scalar write remains after failure"), I->GetPropertyValue_InContainer(Row), 21);
    TestTrue(TEXT("failed dirty check reports write"), DirtyConflict->GetObjectField(TEXT("operation_result"))->GetBoolField(TEXT("scalar_write_attempted")));
    TestFalse(TEXT("dirty failure does not claim unchanged"), DirtyConflict->GetObjectField(TEXT("operation_result"))->HasField(TEXT("changed")));
    }
    {
    const bool WasTransactional = T->HasAnyFlags(RF_Transactional);
    T->ClearFlags(RF_Transactional);
    ON_SCOPE_EXIT { if (WasTransactional) T->SetFlags(RF_Transactional); else T->ClearFlags(RF_Transactional); };
    const bool DirtyBeforeBegin = TP->IsDirty();
    int32 StartedCount = 0;
    const FDelegateHandle TransactionHandle = TestTrans->OnTransactionStateChanged().AddLambda(
        [&](const FTransactionContext&, ETransactionStateEventType State)
        {
            if (State == ETransactionStateEventType::TransactionStarted)
            {
                ++StartedCount;
                I->SetPropertyValue_InContainer(Row, 23);
            }
        });
    ON_SCOPE_EXIT { TestTrans->OnTransactionStateChanged().Remove(TransactionHandle); };
    auto BeginConflict = MakeShared<FJsonObject>();
    TestFalse(TEXT("transaction begin conflict rejected"), ApplyDataTableEdit(T, MakeOp(false, 21, 25), BeginConflict, Error));
    TestEqual(TEXT("transaction started callback count"), StartedCount, 1);
    TestEqual(TEXT("transaction begin conflict code"), Error, FString(TEXT("precondition_changed_during_transaction_begin")));
    TestEqual(TEXT("transaction begin competing value retained"), I->GetPropertyValue_InContainer(Row), 23);
    TestEqual(TEXT("transaction begin control unchanged"), I->GetPropertyValue_InContainer(Other), 99);
    TestTrue(TEXT("begin conflict leaves transactional flag set"), T->HasAnyFlags(RF_Transactional));
    TestEqual(TEXT("begin conflict preserves package dirty state"), TP->IsDirty(), DirtyBeforeBegin);
    const auto Out = BeginConflict->GetObjectField(TEXT("operation_result"));
    TestFalse(TEXT("begin conflict initially nontransactional"), Out->GetBoolField(TEXT("transactional_before")));
    TestTrue(TEXT("begin conflict reports flag set"), Out->GetBoolField(TEXT("transactional_set")));
    TestFalse(TEXT("begin conflict Modify not attempted"), Out->GetBoolField(TEXT("modify_attempted")));
    TestFalse(TEXT("begin conflict no transaction saved"), Out->GetBoolField(TEXT("modify_saved_transaction")));
    TestTrue(TEXT("begin conflict mutation attempted"), Out->GetBoolField(TEXT("mutation_attempted")));
    TestTrue(TEXT("begin conflict transaction started"), Out->GetBoolField(TEXT("transaction_started")));
    TestTrue(TEXT("begin conflict transaction ended"), Out->GetBoolField(TEXT("transaction_ended")));
    TestFalse(TEXT("begin conflict scalar write not attempted"), Out->GetBoolField(TEXT("scalar_write_attempted")));
    TestFalse(TEXT("begin conflict notifications not started"), Out->GetBoolField(TEXT("notifications_started")));
    TestFalse(TEXT("begin conflict notifications not completed"), Out->GetBoolField(TEXT("notifications_completed")));
    TestFalse(TEXT("begin conflict does not claim changed"), Out->HasField(TEXT("changed")));
    }
    {
    const bool DirtyBeforeTest = TP->IsDirty();
    const bool WasTransactional = T->HasAnyFlags(RF_Transactional);
    TP->SetDirtyFlag(false);
    T->ClearFlags(RF_Transactional);
    ON_SCOPE_EXIT {
        TP->SetDirtyFlag(DirtyBeforeTest);
        if (WasTransactional) T->SetFlags(RF_Transactional); else T->ClearFlags(RF_Transactional);
    };
    auto DirtyBeginOp = MakeOp(false, 23, 25);
    int32 StartedCount = 0;
    const FDelegateHandle TransactionHandle = TestTrans->OnTransactionStateChanged().AddLambda(
        [&](const FTransactionContext&, ETransactionStateEventType State)
        {
            if (State == ETransactionStateEventType::TransactionStarted)
            {
                ++StartedCount;
                TP->SetDirtyFlag(true);
            }
        });
    ON_SCOPE_EXIT { TestTrans->OnTransactionStateChanged().Remove(TransactionHandle); };
    auto DirtyBeginConflict = MakeShared<FJsonObject>();
    TestFalse(TEXT("dirty transaction begin conflict rejected"), ApplyDataTableEdit(T, DirtyBeginOp, DirtyBeginConflict, Error));
    TestEqual(TEXT("dirty begin callback count"), StartedCount, 1);
    TestEqual(TEXT("dirty begin conflict code"), Error, FString(TEXT("precondition_changed_during_transaction_begin")));
    TestEqual(TEXT("dirty begin preserves row"), I->GetPropertyValue_InContainer(Row), 23);
    TestEqual(TEXT("dirty begin preserves control"), I->GetPropertyValue_InContainer(Other), 99);
    TestTrue(TEXT("dirty begin callback side effect retained"), TP->IsDirty());
    TestTrue(TEXT("dirty begin leaves transactional flag set"), T->HasAnyFlags(RF_Transactional));
    TestFalse(TEXT("dirty begin transaction inactive"), TestTrans->IsActive());
    const auto Out = DirtyBeginConflict->GetObjectField(TEXT("operation_result"));
    TestFalse(TEXT("dirty begin initially nontransactional"), Out->GetBoolField(TEXT("transactional_before")));
    TestTrue(TEXT("dirty begin reports flag set"), Out->GetBoolField(TEXT("transactional_set")));
    TestTrue(TEXT("dirty begin mutation attempted"), Out->GetBoolField(TEXT("mutation_attempted")));
    TestTrue(TEXT("dirty begin transaction started"), Out->GetBoolField(TEXT("transaction_started")));
    TestTrue(TEXT("dirty begin transaction ended"), Out->GetBoolField(TEXT("transaction_ended")));
    TestFalse(TEXT("dirty begin Modify not attempted"), Out->GetBoolField(TEXT("modify_attempted")));
    TestFalse(TEXT("dirty begin no transaction saved"), Out->GetBoolField(TEXT("modify_saved_transaction")));
    TestFalse(TEXT("dirty begin scalar write not attempted"), Out->GetBoolField(TEXT("scalar_write_attempted")));
    TestFalse(TEXT("dirty begin notifications not started"), Out->GetBoolField(TEXT("notifications_started")));
    TestFalse(TEXT("dirty begin notifications not completed"), Out->GetBoolField(TEXT("notifications_completed")));
    TestFalse(TEXT("dirty begin not saved"), Out->GetBoolField(TEXT("saved")));
    TestFalse(TEXT("dirty begin not atomic"), Out->GetBoolField(TEXT("atomic")));
    TestFalse(TEXT("dirty begin no row ABA detection"), Out->GetBoolField(TEXT("row_aba_detection")));
    TestEqual(TEXT("dirty begin reports original value"), Out->GetIntegerField(TEXT("value_before")), 23);
    TestFalse(TEXT("dirty begin has no value after"), Out->HasField(TEXT("value_after")));
    TestFalse(TEXT("dirty begin does not claim changed"), Out->HasField(TEXT("changed")));
    }
    {
    const bool HadScriptFlag = TP->HasAnyPackageFlags(PKG_ContainsScript);
    const bool DirtyBeforeModify = TP->IsDirty();
    TP->SetPackageFlags(PKG_ContainsScript);
    ON_SCOPE_EXIT { if (!HadScriptFlag) TP->ClearPackageFlags(PKG_ContainsScript); };
    auto SaveFailure = MakeShared<FJsonObject>();
    TestFalse(TEXT("script package cannot save Modify to transaction"), ApplyDataTableEdit(T, MakeOp(false, 23, 25), SaveFailure, Error));
    TestEqual(TEXT("Modify save failure code"), Error, FString(TEXT("transaction_save_failed")));
    TestEqual(TEXT("Modify save failure preserves row"), I->GetPropertyValue_InContainer(Row), 23);
    TestEqual(TEXT("Modify save failure preserves control"), I->GetPropertyValue_InContainer(Other), 99);
    TestEqual(TEXT("Modify save failure preserves dirty state"), TP->IsDirty(), DirtyBeforeModify);
    const auto Out = SaveFailure->GetObjectField(TEXT("operation_result"));
    TestTrue(TEXT("Modify failure mutation attempted"), Out->GetBoolField(TEXT("mutation_attempted")));
    TestTrue(TEXT("Modify failure transaction started"), Out->GetBoolField(TEXT("transaction_started")));
    TestTrue(TEXT("Modify failure transaction ended"), Out->GetBoolField(TEXT("transaction_ended")));
    TestTrue(TEXT("Modify failure reports attempt"), Out->GetBoolField(TEXT("modify_attempted")));
    TestFalse(TEXT("Modify failure reports no saved transaction"), Out->GetBoolField(TEXT("modify_saved_transaction")));
    TestFalse(TEXT("Modify failure no scalar write"), Out->GetBoolField(TEXT("scalar_write_attempted")));
    TestFalse(TEXT("Modify failure no notifications started"), Out->GetBoolField(TEXT("notifications_started")));
    TestFalse(TEXT("Modify failure no notifications completed"), Out->GetBoolField(TEXT("notifications_completed")));
    TestFalse(TEXT("Modify failure does not claim changed"), Out->HasField(TEXT("changed")));
    }
    {
    UTransBuffer* Replacement = NewObject<UTransBuffer>();
    Replacement->AddToRoot();
    Replacement->Initialize(16 * 1024 * 1024);
    int32 StartedCount = 0, FinalizedCount = 0;
    const FDelegateHandle SwitchHandle = TestTrans->OnTransactionStateChanged().AddLambda(
        [&](const FTransactionContext&, ETransactionStateEventType State)
        {
            if (State == ETransactionStateEventType::TransactionStarted) { ++StartedCount; GEditor->Trans = Replacement; }
            if (State == ETransactionStateEventType::TransactionFinalized) ++FinalizedCount;
        });
    auto Switched = MakeShared<FJsonObject>();
    const bool AcceptedSwitch = ApplyDataTableEdit(T, MakeOp(false, 23, 25), Switched, Error);
    TestTrans->OnTransactionStateChanged().Remove(SwitchHandle);
    GEditor->Trans = TestTrans;
    Replacement->RemoveFromRoot();
    TestFalse(TEXT("begin transactor switch rejected"), AcceptedSwitch);
    TestEqual(TEXT("switch conflict code"), Error, FString(TEXT("precondition_changed_during_transaction_begin")));
    TestEqual(TEXT("original begin broadcast"), StartedCount, 1);
    TestEqual(TEXT("original end broadcast"), FinalizedCount, 1);
    TestFalse(TEXT("original transaction inactive"), TestTrans->IsActive());
    TestFalse(TEXT("switch no scalar write"), Switched->GetObjectField(TEXT("operation_result"))->GetBoolField(TEXT("scalar_write_attempted")));
    TestTrue(TEXT("switch original transaction ended"), Switched->GetObjectField(TEXT("operation_result"))->GetBoolField(TEXT("transaction_ended")));
    TestEqual(TEXT("switch retains value"), I->GetPropertyValue_InContainer(Row), 23);
    }
    {
    int32 FinalizedCount = 0;
    int32 WrittenValueAtFinalization = 0;
    const FDelegateHandle TransactionHandle = TestTrans->OnTransactionStateChanged().AddLambda(
        [&](const FTransactionContext&, ETransactionStateEventType State)
        {
            if (State == ETransactionStateEventType::TransactionFinalized)
            {
                ++FinalizedCount;
                WrittenValueAtFinalization = I->GetPropertyValue_InContainer(Row);
                I->SetPropertyValue_InContainer(Row, 26);
                I->SetPropertyValue_InContainer(Other, 100);
            }
        });
    ON_SCOPE_EXIT { TestTrans->OnTransactionStateChanged().Remove(TransactionHandle); };
    auto FinalizedConflict = MakeShared<FJsonObject>();
    TestFalse(TEXT("transaction finalized conflict rejected"), ApplyDataTableEdit(T, MakeOp(false, 23, 25), FinalizedConflict, Error));
    TestEqual(TEXT("transaction finalized callback count"), FinalizedCount, 1);
    TestEqual(TEXT("transaction finalized conflict code"), Error, FString(TEXT("postcondition_mismatch")));
    TestEqual(TEXT("scalar written before finalization"), WrittenValueAtFinalization, 25);
    TestEqual(TEXT("finalization competing value retained"), I->GetPropertyValue_InContainer(Row), 26);
    TestEqual(TEXT("finalization control competing value retained"), I->GetPropertyValue_InContainer(Other), 100);
    const auto Out = FinalizedConflict->GetObjectField(TEXT("operation_result"));
    TestTrue(TEXT("finalized conflict mutation attempted"), Out->GetBoolField(TEXT("mutation_attempted")));
    TestTrue(TEXT("finalized conflict transaction started"), Out->GetBoolField(TEXT("transaction_started")));
    TestTrue(TEXT("finalized conflict transaction ended"), Out->GetBoolField(TEXT("transaction_ended")));
    TestTrue(TEXT("finalized conflict scalar write attempted"), Out->GetBoolField(TEXT("scalar_write_attempted")));
    TestTrue(TEXT("finalized conflict notifications started"), Out->GetBoolField(TEXT("notifications_started")));
    TestTrue(TEXT("finalized conflict notifications completed"), Out->GetBoolField(TEXT("notifications_completed")));
    TestFalse(TEXT("finalized conflict does not claim changed"), Out->HasField(TEXT("changed")));
    }
    return true;
}
#endif
