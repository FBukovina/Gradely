#!/bin/bash
# Compiles the real assistant guide for iOS and the Mac, then checks which
# assistants Gradey recognises and offers. Fictional connections, no network.
set -euo pipefail
cd "$(dirname "$0")/.."
if xcrun simctl list devices | grep -Eq '\((Booted|Booting)\)'; then echo 'Shut down simulators first.'; exit 1; fi
d=$(mktemp -d "${TMPDIR:-/tmp}/gradey-assistants.XXXXXXXX")
trap 'test -d "$d" && rm -r "$d"' EXIT
{
  printf 'import SwiftUI\n'
  sed -n '/^enum AssistantLogo {/,/^}/p' Gradely/Views/LinkedDevicesView.swift
  sed -n '/^enum WebConnectionKind:/,/^}/p' Gradely/Platform/LinkedWebDeviceService.swift
} > "$d/Real.swift"
grep -q '^enum AssistantLogo {' "$d/Real.swift" && grep -q '^enum WebConnectionKind:' "$d/Real.swift"
# Design system and account pieces the guide only passes through.
cat > "$d/Support.swift" <<'SWIFT'
import SwiftUI
struct LinkedWebDevice {
    var connectionKind: WebConnectionKind?
    var connectorHost: String?
    var connectorVerified: Bool?
    var expiresAt = Date(timeIntervalSince1970: 200)
}
@MainActor @Observable final class LinkedDevicesViewModel {
    var listFailed = false
    var isInspectingQR = false
    var devices: [LinkedWebDevice] = []
    var pendingApproval: Int?
}
enum AgeAttestationKind { case sixteenOrOlder, thirteenToFifteenWithParent, underThirteen }
@MainActor final class AgeAttestationStore {
    static let shared = AgeAttestationStore()
    var kind: AgeAttestationKind? = .sixteenOrOlder
    var allowsChatGPT: Bool { kind != nil && kind != .underThirteen }
}
enum Spacing { static let xs: CGFloat = 4, sm: CGFloat = 8, md: CGFloat = 12, lg: CGFloat = 20 }
enum Brand { static let primary = Color.teal }
extension Color { static let gradelyTertiaryFill = Color.gray }
extension Font { static func gradely(_ style: Font.TextStyle) -> Font { .system(style) } }
struct DetailSectionHeader: View { let title: LocalizedStringKey; var body: some View { Text(title) } }
struct GradelyIcon: View {
    init(_ name: String, size: CGFloat) {}
    var body: some View { EmptyView() }
}
struct GradelyLabel: View {
    init(_ title: LocalizedStringKey, systemImage: String) {}
    var body: some View { EmptyView() }
}
struct PrimaryButtonStyle: ButtonStyle {
    var showsGlow = true
    func makeBody(configuration: Configuration) -> some View { configuration.label }
}
SWIFT
cat > "$d/main.swift" <<'SWIFT'
import SwiftUI
let google = "oauth-redirect.googleusercontent.com"
for (host, expected) in [("claude.ai", AssistantLogo.claude), ("claude.com", .claude), ("chatgpt.com", .chatGPT),
                         ("chat.openai.com", .chatGPT), (google, .gemini)] {
    precondition(AssistantLogo(host: host, verified: true) == expected, host)
    // The name and the address alone never vouch for a connection.
    for verified in [false, nil] as [Bool?] { precondition(AssistantLogo(host: host, verified: verified) == nil, host) }
}
for host in ["oauth-redirect-sandbox.googleusercontent.com", "example.googleusercontent.com", "googleusercontent.com",
             "gemini.google.com", google + ".example.org", nil] as [String?] {
    precondition(AssistantLogo(host: host, verified: true) == nil, host ?? "nil")
}
let now = Date(timeIntervalSince1970: 100)
let gemini = LinkedWebDevice(connectionKind: .connector, connectorHost: google, connectorVerified: true)
precondition(AssistantLogo.gemini.hasApproval(in: [gemini], now: now))
precondition(!AssistantLogo.gemini.hasApproval(in: [gemini], now: gemini.expiresAt))
precondition(!AssistantLogo.chatGPT.hasApproval(in: [gemini], now: now))
precondition(!AssistantLogo.claude.hasApproval(in: [gemini], now: now))
var unverified = gemini
unverified.connectorVerified = false
precondition(!AssistantLogo.gemini.hasApproval(in: [unverified], now: now))
precondition(AssistantLogo.gemini.name == "Gemini" && AssistantLogo.chatGPT.name == "ChatGPT" && AssistantLogo.claude.name == "Claude")
precondition(AssistantLogo.gemini.address == "https://gradey.eu/mcp")
for other in [AssistantLogo.chatGPT, .claude] { precondition(other.address == "https://gradey.openside.tech/mcp") }
print("PASS Gemini is recognised only when verified and has its own address. ChatGPT and Claude are unchanged")
SWIFT
python3 - Gradely/Views/AssistantSetup.swift Gradely/Resources/Localizable.xcstrings <<'PY'
import json, re, sys
keys = set(re.findall(r'"(mcp\.[\w.]+)"', open(sys.argv[1], encoding="utf-8").read()))
strings = json.load(open(sys.argv[2], encoding="utf-8"))["strings"]
for key in keys:
    texts = {k: v["stringUnit"]["value"] for k, v in strings[key]["localizations"].items()}
    assert set(texts) >= {"cs", "cs-US", "en", "en-CO"} and all(texts.values()), key
    assert texts["cs"] == texts["cs-US"] and texts["en"] == texts["en-CO"], key
assert len([k for k in keys if ".gemini." in k]) == 5
print(f"PASS {len(keys)} guide texts in Czech and English")
PY
sources=("$d/Real.swift" "$d/Support.swift" Gradely/Views/AssistantSetup.swift)
settings=(-swift-version 5 -default-isolation MainActor)
xcrun --sdk iphonesimulator swiftc -typecheck -parse-as-library "${settings[@]}" -D DEBUG \
  -target arm64-apple-ios18.0-simulator "${sources[@]}"
echo 'PASS iOS type check'
xcrun --sdk macosx swiftc "${settings[@]}" -o "$d/check" "${sources[@]}" "$d/main.swift"
"$d/check"
