#include "LoopbackTransport.h"
#include "RequestExecutor.h"
#include "BridgeUtils.h"
#include "Serialization/JsonSerializer.h"
#include "Windows/WindowsHWrapper.h"
#define UI UI_ST
THIRD_PARTY_INCLUDES_START
#include "libwebsockets.h"
THIRD_PARTY_INCLUDES_END
#undef UI

namespace {
struct FHttpState { FString Path, Credential; TArray<uint8> Body, Response; int32 Expected = 0, Offset = 0; bool bHeaders = false; };
struct FConnection { FHttpState* Http; };
FLoopbackTransport* Server(lws* Socket) { return static_cast<FLoopbackTransport*>(lws_context_user(lws_get_context(Socket))); }
FString Header(lws* Socket, lws_token_indexes Token, int32 Limit) {
    const int32 Length = lws_hdr_total_length(Socket, Token); if (Length <= 0 || Length > Limit) return FString();
    TArray<char> Buffer; Buffer.SetNumZeroed(Length + 1); if (lws_hdr_copy(Socket, Buffer.GetData(), Buffer.Num(), Token) != Length) return FString();
    return FString(UTF8_TO_TCHAR(Buffer.GetData()));
}
FString Credential(lws* Socket) { FString Value = Header(Socket, WSI_TOKEN_HTTP_AUTHORIZATION, 128); return Value.RemoveFromStart(TEXT("Bearer ")) ? Value : FString(); }
int Callback(lws* Socket, lws_callback_reasons Reason, void* User, void* Input, size_t Length) {
    auto* Connection = static_cast<FConnection*>(User); auto* Transport = Server(Socket); if (!Transport || !Transport->Executor) return 0;
    switch (Reason) {
    case LWS_CALLBACK_FILTER_HTTP_CONNECTION:
        if (!Transport->Connections.Contains(Socket) && Transport->Connections.Num() >= 32) return 1;
        Transport->Connections.Add(Socket); return 0;
    case LWS_CALLBACK_FILTER_PROTOCOL_CONNECTION:
        if (!Transport->Executor->Authenticate(Credential(Socket)) || (!Transport->Connections.Contains(Socket) && Transport->Connections.Num() >= 32)) return 1;
        Transport->Connections.Add(Socket); return 0;
    case LWS_CALLBACK_WSI_DESTROY:
        Transport->Subscribers.Remove(Socket); Transport->Connections.Remove(Socket); return 0;
    case LWS_CALLBACK_ESTABLISHED:
        Transport->Subscribers.Add(Socket); return 0;
    case LWS_CALLBACK_CLOSED:
        Transport->Subscribers.Remove(Socket); return 0;
    case LWS_CALLBACK_RECEIVE:
        return -1;
    case LWS_CALLBACK_SERVER_WRITEABLE: {
        auto* Queue = Transport->Subscribers.Find(Socket); if (!Queue || Queue->Num() == 0) return 0;
        FTCHARToUTF8 Utf8(*(*Queue)[0]); TArray<uint8> Buffer; Buffer.SetNumUninitialized(LWS_PRE + Utf8.Length()); FMemory::Memcpy(Buffer.GetData() + LWS_PRE, Utf8.Get(), Utf8.Length());
        if (lws_write(Socket, Buffer.GetData() + LWS_PRE, Utf8.Length(), LWS_WRITE_TEXT) != Utf8.Length()) return -1;
        Queue->RemoveAt(0); if (Queue->Num()) lws_callback_on_writable(Socket); return 0;
    }
    case LWS_CALLBACK_HTTP: {
        if (!Connection) return -1; delete Connection->Http; Connection->Http = nullptr;
        if (!lws_hdr_total_length(Socket, WSI_TOKEN_POST_URI)) return -1;
        FString Size = Header(Socket, WSI_TOKEN_HTTP_CONTENT_LENGTH, 12); if (Size.IsEmpty() || !Size.IsNumeric()) return -1;
        int64 Expected = FCString::Atoi64(*Size); if (Expected <= 0 || Expected > BridgeLimits::MaxRequestBytes + 1024) return -1;
        Connection->Http = new FHttpState(); Connection->Http->Expected = static_cast<int32>(Expected); Connection->Http->Credential = Credential(Socket);
        Connection->Http->Path = FString(UTF8_TO_TCHAR(static_cast<const char*>(Input))); return 0;
    }
    case LWS_CALLBACK_HTTP_BODY: {
        if (!Connection || !Connection->Http || Length > static_cast<size_t>(Connection->Http->Expected - Connection->Http->Body.Num())) return -1;
        Connection->Http->Body.Append(static_cast<const uint8*>(Input), static_cast<int32>(Length)); return 0;
    }
    case LWS_CALLBACK_HTTP_BODY_COMPLETION: {
        if (!Connection || !Connection->Http) return -1; FHttpState& State = *Connection->Http;
        if (State.Body.Num() != State.Expected) return -1;
        FUTF8ToTCHAR Decoded(reinterpret_cast<const ANSICHAR*>(State.Body.GetData()), State.Body.Num()); TSharedPtr<FJsonObject> InputObject;
        if (!FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(FString(Decoded.Length(), Decoded.Get())), InputObject) || !InputObject.IsValid()) return -1;
        TSharedRef<FJsonObject> Output = State.Path == TEXT("/request") ? Transport->Executor->Submit(InputObject.ToSharedRef(), State.Credential) :
            State.Path == TEXT("/lookup") ? Transport->Executor->Lookup(InputObject.ToSharedRef(), State.Credential) : MakeShared<FJsonObject>();
        if (State.Path != TEXT("/request") && State.Path != TEXT("/lookup")) return -1;
        State.Credential.Empty(); FString Text; if (!FJsonSerializer::Serialize(Output, TJsonWriterFactory<TCHAR, TCondensedJsonPrintPolicy<TCHAR>>::Create(&Text))) return -1;
        FTCHARToUTF8 Utf8(*Text); if (Utf8.Length() > 8 * 1024 * 1024 + 4096) return -1;
        State.Response.Append(reinterpret_cast<const uint8*>(Utf8.Get()), Utf8.Length()); lws_callback_on_writable(Socket); return 0;
    }
    case LWS_CALLBACK_HTTP_WRITEABLE: {
        if (!Connection || !Connection->Http) return -1; FHttpState& State = *Connection->Http;
        if (!State.bHeaders) {
            unsigned char Buffer[LWS_PRE + 1024]; unsigned char* P = Buffer + LWS_PRE; unsigned char* End = Buffer + sizeof(Buffer);
            if (lws_add_http_common_headers(Socket, 200, "application/json", State.Response.Num(), &P, End) || lws_finalize_write_http_header(Socket, Buffer + LWS_PRE, &P, End)) return -1;
            State.bHeaders = true; lws_callback_on_writable(Socket); return 0;
        }
        const int32 Count = FMath::Min(16384, State.Response.Num() - State.Offset); TArray<uint8> Buffer; Buffer.SetNumUninitialized(LWS_PRE + Count);
        FMemory::Memcpy(Buffer.GetData() + LWS_PRE, State.Response.GetData() + State.Offset, Count);
        const bool Last = State.Offset + Count == State.Response.Num();
        if (lws_write(Socket, Buffer.GetData() + LWS_PRE, Count, Last ? LWS_WRITE_HTTP_FINAL : LWS_WRITE_HTTP) != Count) return -1;
        State.Offset += Count; if (!Last) { lws_callback_on_writable(Socket); return 0; }
        return lws_http_transaction_completed(Socket) ? -1 : 0;
    }
    case LWS_CALLBACK_CLOSED_HTTP:
        if (Connection) { delete Connection->Http; Connection->Http = nullptr; } return 0;
    default: return 0;
    }
}
lws_protocols Protocols[] = { { "ue427.v2", Callback, sizeof(FConnection), 65536 }, { nullptr, nullptr, 0, 0 } };
}
bool FLoopbackTransport::Start(FRequestExecutor& InExecutor) {
    Executor = &InExecutor; lws_context_creation_info Info = {}; Info.options = LWS_SERVER_OPTION_EXPLICIT_VHOSTS | LWS_SERVER_OPTION_DISABLE_IPV6; Info.user = this;
    Context = lws_create_context(&Info); if (!Context) return false;
    Info.port = 0; Info.iface = "127.0.0.1"; Info.protocols = Protocols; Info.gid = -1; Info.uid = -1;
    lws_vhost* Vhost = lws_create_vhost(Context, &Info); if (!Vhost) { Stop(); return false; }
    Port = lws_get_vhost_listen_port(Vhost); if (Port <= 0) { Stop(); return false; }
    Executor->SetObserver([this](const TSharedRef<FJsonObject>& Snapshot) { Publish(Snapshot); }); return true;
}
void FLoopbackTransport::Stop() { if (Executor) Executor->SetObserver(nullptr); if (Context) lws_context_destroy(Context); Context = nullptr; Executor = nullptr; Subscribers.Empty(); Connections.Empty(); Port = 0; }
void FLoopbackTransport::Tick() { if (Context) lws_service(Context, 0); }
void FLoopbackTransport::Publish(const TSharedRef<FJsonObject>& Snapshot) {
    auto Notification = MakeShared<FJsonObject>(); for (const auto& Field : Snapshot->Values) if (Field.Key != TEXT("receipt")) Notification->SetField(Field.Key, Field.Value);
    FString Text; if (!FJsonSerializer::Serialize(Notification, TJsonWriterFactory<TCHAR, TCondensedJsonPrintPolicy<TCHAR>>::Create(&Text))) return;
    for (auto& Item : Subscribers) { if (Item.Value.Num() >= 128) { Item.Value.RemoveAt(0); } Item.Value.Add(Text); lws_callback_on_writable(Item.Key); }
}
