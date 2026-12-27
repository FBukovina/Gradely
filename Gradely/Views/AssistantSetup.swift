import SwiftUI
#if os(iOS)
import UIKit
#elseif os(macOS)
import AppKit
#endif

extension AssistantLogo {
    var name: String {
        switch self {
        case .chatGPT: "ChatGPT"
        case .claude: "Claude"
        case .gemini: "Gemini"
        }
    }

    var settingsURL: URL {
        switch self {
        case .chatGPT: URL(string: "https://chatgpt.com/plugins")!
        case .claude: URL(string: "https://claude.ai/customize/connectors")!
        case .gemini: URL(string: "https://gemini.google.com/")!
        }
    }

    /// Both addresses lead to the same server. Google appears to name a custom
    /// app after its domain, so Gemini gets the one that says Gradey.
    var address: String {
        switch self {
        case .chatGPT, .claude: "https://gradey.openside.tech/mcp"
        case .gemini: "https://gradey.eu/mcp"
        }
    }

    fileprivate struct Steps {
        let start, open, auth, approve: LocalizedStringKey
    }

    fileprivate var steps: Steps {
        switch self {
        case .chatGPT:
            Steps(start: "mcp.guide.chatGPT.start", open: "mcp.guide.chatGPT.open",
                  auth: "mcp.guide.chatGPT.auth", approve: "mcp.guide.chatGPT.approve")
        case .claude:
            Steps(start: "mcp.guide.claude.start", open: "mcp.guide.claude.open",
                  auth: "mcp.guide.claude.auth", approve: "mcp.guide.claude.approve")
        case .gemini:
            Steps(start: "mcp.guide.gemini.start", open: "mcp.guide.gemini.open",
                  auth: "mcp.guide.gemini.auth", approve: "mcp.guide.gemini.approve")
        }
    }

    /// This is a grant in Gradey. Only the assistant can confirm that the
    /// browser returned to it and completed the OAuth exchange.
    func hasApproval(in devices: [LinkedWebDevice], now: Date) -> Bool {
        devices.contains { device in
            device.connectionKind == .connector && device.expiresAt > now
                && AssistantLogo(host: device.connectorHost, verified: device.connectorVerified) == self
        }
    }
}

struct AssistantSetup: View {
    // The assistant rollout is independent of Gradey Club.
    #if os(iOS) && (GRADEY_INTERNAL_BETA || DEBUG)
    static let isAvailable = true
    #else
    static let isAvailable = false
    #endif

    let model: LinkedDevicesViewModel
    @Binding var selected: AssistantLogo?
    let scan: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.md) {
            DetailSectionHeader(title: "mcp.guide.title")
            VStack(spacing: Spacing.sm) {
                choice(.chatGPT)
                choice(.claude)
                choice(.gemini)
            }
            if let assistant = selected {
                if assistant == .chatGPT {
                    Text("mcp.guide.chatGPT.age")
                        .font(.gradely(.subheadline))
                        .fixedSize(horizontal: false, vertical: true)
                }
                if assistant == .gemini {
                    Text("mcp.guide.gemini.limits")
                        .font(.gradely(.subheadline))
                        .fixedSize(horizontal: false, vertical: true)
                }
                if isOldEnough(for: assistant) {
                    instructions(assistant)
                }
                Text("mcp.setup.privacy")
                    .font(.gradely(.footnote))
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                Text("mcp.guide.intro")
                    .font(.gradely(.subheadline))
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .tint(Brand.primary)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("assistantSetup")
        #if DEBUG
        .onAppear {
            let args = ProcessInfo.processInfo.arguments
            if args.contains("-uiTestingMockAPI"), args.contains("-uiTestingMCPGuide") {
                selected = args.contains("-uiTestingClaudeGuide") ? .claude
                    : args.contains("-uiTestingGeminiGuide") ? .gemini : .chatGPT
            }
        }
        #endif
    }

    private func isOldEnough(for assistant: AssistantLogo) -> Bool {
        switch assistant {
        case .chatGPT: AgeAttestationStore.shared.allowsChatGPT
        // Google asks for 18 and checks it on the Google Account. Gradey only
        // knows about 16, which is enough to skip steps that can't work.
        case .gemini: AgeAttestationStore.shared.kind == .sixteenOrOlder
        case .claude: true
        }
    }

    private func choice(_ assistant: AssistantLogo) -> some View {
        let active = selected == assistant
        let approved = !model.listFailed && assistant.hasApproval(in: model.devices, now: .now)
        return Button {
            selected = active ? nil : assistant
        } label: {
            HStack(spacing: Spacing.sm) {
                assistant.image(size: 23)
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: assistant.name)
                        .font(.gradely(.headline))
                    Text(approved ? "mcp.guide.approved" : "mcp.guide.setup")
                        .font(.gradely(.caption))
                        .foregroundStyle(approved ? Brand.primary : Color.secondary)
                }
                Spacer(minLength: 0)
                Image(systemName: active ? "chevron.up" : "chevron.down")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .accessibilityHidden(true)
            }
            .fixedSize(horizontal: false, vertical: true)
            .padding(Spacing.md)
            .frame(maxWidth: .infinity, minHeight: 68, alignment: .leading)
            .background(active ? Brand.primary.opacity(0.10) : Color.gradelyTertiaryFill,
                        in: RoundedRectangle(cornerRadius: 16))
            .overlay {
                RoundedRectangle(cornerRadius: 16)
                    .strokeBorder(Brand.primary.opacity(active ? 0.6 : 0), lineWidth: 1)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(active ? .isSelected : [])
        .accessibilityIdentifier("mcpChoice-\(assistant.name)")
    }

    private func instructions(_ assistant: AssistantLogo) -> some View {
        VStack(alignment: .leading, spacing: Spacing.lg) {
            step(1, assistant.steps.start) {
                Link(destination: assistant.settingsURL) {
                    Label(assistant.steps.open, systemImage: "arrow.up.right")
                        .font(.gradely(.subheadline).weight(.semibold))
                        .frame(minHeight: 44)
                }
                .accessibilityIdentifier("mcpOpenSettings")
            }
            step(2, assistant.steps.auth) {
                MCPAddressButton(value: assistant.address)
                    .padding(.horizontal, Spacing.sm)
                    .background(Color.gradelyTertiaryFill, in: RoundedRectangle(cornerRadius: 12))
                    .accessibilityIdentifier("copyMCPAddress")
            }
            step(3, assistant.steps.approve) {
                #if os(iOS)
                Button(action: scan) {
                    GradelyLabel("settings.linkedDevices.linkAction", systemImage: "qr-code-scan")
                        .padding(.horizontal, Spacing.sm)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .buttonStyle(PrimaryButtonStyle(showsGlow: false))
                .disabled(model.isInspectingQR || model.pendingApproval != nil)
                .accessibilityIdentifier("mcpScanQR")
                #endif
            }
        }
        .padding(.top, Spacing.xs)
        .id(assistant)
    }

    private func step<Body: View>(_ number: Int, _ text: LocalizedStringKey,
                                  @ViewBuilder body: () -> Body) -> some View {
        HStack(alignment: .top, spacing: Spacing.md) {
            Text(verbatim: String(number))
                .font(.gradely(.subheadline).weight(.bold))
                .foregroundStyle(Brand.primary)
                .frame(minWidth: 26, minHeight: 26)
                .background(Brand.primary.opacity(0.12), in: Circle())
            VStack(alignment: .leading, spacing: Spacing.sm) {
                Text(text)
                    .font(.gradely(.subheadline))
                    .fixedSize(horizontal: false, vertical: true)
                body()
            }
        }
    }
}

private struct MCPAddressButton: View {
    let value: String
    @State private var copies = 0
    @State private var copied = false

    var body: some View {
        Button {
            #if os(iOS)
            UIPasteboard.general.string = value
            #elseif os(macOS)
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(value, forType: .string)
            #endif
            copies += 1
            copied = true
        } label: {
            HStack(spacing: Spacing.sm) {
                Text(verbatim: value)
                    .font(.system(.footnote, design: .monospaced))
                    .foregroundStyle(.primary)
                    .multilineTextAlignment(.leading)
                Spacer(minLength: 0)
                Image(systemName: copied ? "checkmark" : "doc.on.doc")
                    .foregroundStyle(Brand.primary)
                    .frame(width: 24)
            }
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(copied ? "club.invite.copied" : "mcp.setup.copy"))
        .accessibilityValue(Text(verbatim: value))
        .sensoryFeedback(.success, trigger: copies)
        .task(id: copies) {
            guard copied else { return }
            do { try await Task.sleep(for: .seconds(2)) } catch { return }
            copied = false
        }
    }
}
