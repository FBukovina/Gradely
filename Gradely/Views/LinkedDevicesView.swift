import SwiftUI
#if os(iOS)
import AVFoundation
import UIKit
#endif

/// The server verifies the redirect host. Display names alone never select a logo.
enum AssistantLogo {
    case claude, chatGPT

    init?(host: String?, verified: Bool?) {
        guard verified == true else { return nil }
        switch host {
        case "claude.ai", "claude.com": self = .claude
        case "chatgpt.com", "chat.openai.com": self = .chatGPT
        default: return nil
        }
    }

    func image(size: CGFloat) -> some View {
        Image(self == .claude ? "AssistantClaude" : "AssistantChatGPT")
            .resizable()
            .scaledToFit()
            .foregroundStyle(.primary)
            .frame(width: size, height: size)
            .accessibilityHidden(true)
    }
}

struct AssistantMarks: View {
    var body: some View {
        HStack(spacing: 5) {
            AssistantLogo.chatGPT.image(size: 19)
            AssistantLogo.claude.image(size: 20)
        }
        .accessibilityHidden(true)
    }
}

private struct AssistantSetup: View {
    private let address = "https://gradey.openside.tech/mcp"
    @State private var expanded = false
    @State private var copied = false

    var body: some View {
        SettingsSurface {
            DisclosureGroup(isExpanded: $expanded) {
                VStack(alignment: .leading, spacing: Spacing.md) {
                    Text("mcp.setup.tools")
                    Text("mcp.setup.steps")
                    Text(verbatim: address)
                        .font(.system(.footnote, design: .monospaced))
                        .textSelection(.enabled)
                        .foregroundStyle(Color.gradelyLabel)
                    Button {
                        #if os(iOS)
                        UIPasteboard.general.string = address
                        #elseif os(macOS)
                        NSPasteboard.general.clearContents()
                        NSPasteboard.general.setString(address, forType: .string)
                        #endif
                        copied = true
                    } label: {
                        GradelyLabel(copied ? "club.invite.copied" : "mcp.setup.copy",
                                     systemImage: copied ? "checkmark" : "copy-01")
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.bordered)
                    .accessibilityIdentifier("copyMCPAddress")
                    Text("mcp.setup.privacy").font(.gradely(.footnote))
                }
                .task(id: copied) {
                    guard copied else { return }
                    do { try await Task.sleep(for: .seconds(2)) } catch { return }
                    copied = false
                }
                .padding(.top, Spacing.sm)
                .font(.gradely(.subheadline))
                .foregroundStyle(Color.gradelyLabel.opacity(0.82))
                .fixedSize(horizontal: false, vertical: true)
            } label: {
                HStack(spacing: Spacing.md) {
                    AssistantMarks()
                    Text(verbatim: "ChatGPT & Claude")
                        .font(.gradely(.headline))
                }
            }
            .tint(Brand.primary)
            .accessibilityIdentifier("assistantSetup")
            #if DEBUG
            .onAppear {
                if ProcessInfo.processInfo.arguments.contains("-uiTestingMCPGuide") { expanded = true }
            }
            #endif
        }
    }
}

struct LinkedDevicesSettingsDetail: View {
    @Bindable var viewModel: LinkedDevicesViewModel
    let isGuestMode: Bool
    let hasSchoolSession: Bool
    let onLeaveGuestMode: () -> Void
    let openServices: () -> Void

    @Environment(\.locale) private var locale
    @State private var isScannerPresented = false
    @State private var devicePendingRevoke: LinkedWebDevice?
    @State private var isRevokeAllConfirmationPresented = false
    @State private var expandedIDs: Set<String> = []

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.xl) {
            if isGuestMode {
                guestModePrompt
            } else {
                heroActionSection
                if GradeyClub.isLaunched, hasSchoolSession {
                    AssistantSetup()
                }
                activeSessionsSection
            }
        }
        .frame(maxWidth: 540, alignment: .leading)
        .sheet(isPresented: $isScannerPresented) {
            QRDeviceScannerSheet { rawCode in
                let succeeded = await viewModel.handleScannedCode(rawCode)
                if succeeded {
                    isScannerPresented = false
                }
                return succeeded
            }
        }
        .sheet(item: Binding(
            get: { isScannerPresented ? nil : viewModel.pendingApproval },
            set: { newValue in
                if newValue == nil {
                    Task { await viewModel.cancelPendingApproval() }
                }
            }
        )) { approval in
            LinkWebDeviceConfirmationSheet(
                // The live value: approving adds the confirmation code to it.
                approval: viewModel.pendingApproval ?? approval,
                isApproving: viewModel.isApproving,
                errorMessage: viewModel.errorMessage,
                onApprove: {
                    _ = await viewModel.confirmPendingApproval()
                },
                onCancel: {
                    await viewModel.cancelPendingApproval()
                },
                onDone: {
                    viewModel.finishConfirmation()
                },
                onUnlink: {
                    await viewModel.unlinkConfirmedDevice()
                }
            )
            .interactiveDismissDisabled(viewModel.isApproving)
        }
        .confirmationDialog(
            devicePendingRevoke?.connectionKind == .browser
                ? "settings.linkedDevices.revoke.title" : "settings.linkedDevices.disconnect.title",
            isPresented: Binding(
                get: { devicePendingRevoke != nil },
                set: { if !$0 { devicePendingRevoke = nil } }
            ),
            titleVisibility: .visible
        ) {
            if let device = devicePendingRevoke {
                Button(device.connectionKind == .browser
                       ? "settings.linkedDevices.revoke.confirm" : "settings.linkedDevices.disconnect", role: .destructive) {
                    Task {
                        await viewModel.revoke(device)
                        devicePendingRevoke = nil
                    }
                }
                .accessibilityIdentifier("linkedDeviceRevokeConfirmButton")
            }
            Button("action.cancel", role: .cancel) {
                devicePendingRevoke = nil
            }
        } message: {
            if let device = devicePendingRevoke {
                Text(verbatim: String(format: AppL10n.string(device.connectionKind == .browser
                    ? "settings.linkedDevices.revoke.browserMessage" : "settings.linkedDevices.revoke.message"),
                    device.browserAndDeviceTitle))
            }
        }
        .confirmationDialog(
            "settings.linkedDevices.revokeAll.title",
            isPresented: $isRevokeAllConfirmationPresented,
            titleVisibility: .visible
        ) {
            Button("settings.linkedDevices.revokeAll.confirm", role: .destructive) {
                Task { await viewModel.revokeAll() }
            }
            .accessibilityIdentifier("linkedDevicesRevokeAllConfirmButton")
            Button("action.cancel", role: .cancel) {}
        } message: {
            Text("settings.linkedDevices.revokeAll.message")
        }
        .alert(
            "settings.linkedDevices.title",
            isPresented: Binding(
                get: { viewModel.errorMessage != nil && viewModel.pendingApproval == nil },
                set: { if !$0 { viewModel.clearError() } }
            )
        ) {
            Button("action.ok", role: .cancel) {
                viewModel.clearError()
            }
        } message: {
            Text(viewModel.errorMessage ?? "")
        }
    }

    private var guestModePrompt: some View {
        VStack(alignment: .leading, spacing: Spacing.md) {
            DetailSectionHeader(title: "settings.linkedDevices.title")
            SettingsSurface {
                VStack(alignment: .leading, spacing: Spacing.md) {
                    Text("settings.linkedDevices.guest.message")
                        .font(.gradely(.subheadline))
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)

                    Button(action: onLeaveGuestMode) {
                        GradelyLabel("gradey.guest.accountSection.action", systemImage: "person.crop.circle.badge.checkmark")
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.bordered)
                    .tint(Brand.primary)
                    .accessibilityIdentifier("linkedDevicesSignInButton")
                }
            }
        }
    }

    private var heroActionSection: some View {
        VStack(alignment: .leading, spacing: Spacing.md) {
            Text("settings.linkedDevices.title")
                .font(.gradelyDisplay(size: 30))
                .accessibilityAddTraits(.isHeader)
            #if os(iOS)
            if hasSchoolSession {
                Text("settings.linkedDevices.instructions")
                    .font(.gradely(.body))
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Button {
                isScannerPresented = true
            } label: {
                HStack(spacing: Spacing.sm) {
                    if viewModel.isInspectingQR {
                        ProgressView()
                            .tint(Brand.onAccent)
                    } else {
                        GradelyIcon("qr-code-scan", size: 18)
                    }
                    Text("settings.linkedDevices.linkAction")
                }
            }
            .buttonStyle(PrimaryButtonStyle())
            .disabled(!hasSchoolSession || viewModel.isInspectingQR)
            .accessibilityIdentifier("linkWebDeviceButton")
            #else
            Label {
                Text("settings.linkedDevices.macHint")
                    .fixedSize(horizontal: false, vertical: true)
            } icon: {
                GradelyIcon("smart-phone-01", size: 15)
                    .foregroundStyle(.secondary)
            }
            .font(.gradely(.footnote))
            .foregroundStyle(.secondary)
            .padding(.horizontal, Spacing.xs)
            #endif

            if !hasSchoolSession {
                Label {
                    Text("settings.linkedDevices.error.missingSchool")
                        .fixedSize(horizontal: false, vertical: true)
                } icon: {
                    GradelyIcon("alert-02", size: 14)
                        .foregroundStyle(Color.gradelySystemOrange)
                }
                .font(.gradely(.footnote))
                .foregroundStyle(.secondary)
                .padding(.horizontal, Spacing.xs)
                Button("settings.destination.connected.title", action: openServices)
                    .tint(Brand.primary)
                    .accessibilityIdentifier("linkedDevicesOpenSchoolButton")
            }
        }
    }

    private var activeSessionsSection: some View {
        VStack(alignment: .leading, spacing: Spacing.xl) {
            if viewModel.isLoading {
                ProgressView().controlSize(.small)
            } else if viewModel.listFailed {
                Text("settings.linkedDevices.listFailed")
                    .font(.gradely(.subheadline))
                    .foregroundStyle(.secondary)
                Button("action.retry") { Task { await viewModel.refresh() } }
                    .tint(Brand.primary)
            }

            if viewModel.devices.isEmpty && !viewModel.isLoading && !viewModel.listFailed {
                SettingsSurface {
                    HStack(spacing: Spacing.md) {
                        SettingsIcon(name: "laptop", color: .secondary)
                        VStack(alignment: .leading, spacing: 2) {
                            Text("settings.linkedDevices.empty.title")
                                .font(.gradely(.body).weight(.medium))
                            Text("settings.linkedDevices.empty.message")
                                .font(.gradely(.caption))
                                .foregroundStyle(.secondary)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
                .accessibilityIdentifier("linkedDevicesEmptyState")
            } else if !viewModel.devices.isEmpty {
                ForEach(WebConnectionKind.allCases, id: \.self) { kind in
                    let devices = viewModel.devices.filter { ($0.connectionKind ?? .unknown) == kind }
                    if !devices.isEmpty {
                        VStack(alignment: .leading, spacing: Spacing.md) {
                            DetailSectionHeader(title: groupTitle(kind))
                            SettingsSurface(padding: 0) {
                                ForEach(devices) { device in
                                    if device.id != devices.first?.id { SettingsRowDivider() }
                                    deviceRow(device)
                                }
                            }
                        }
                    }
                }

                SettingsSurface(padding: 0) {
                    Button {
                        isRevokeAllConfirmationPresented = true
                    } label: {
                        SettingsActionRow(
                            title: "settings.linkedDevices.revokeAll.action",
                            iconName: "logout-01",
                            tint: .red,
                            accessory: viewModel.isRevokingAll ? .progress : .none
                        )
                        .settingsRowInsets()
                    }
                    .buttonStyle(.plain)
                    .disabled(viewModel.isRevokingAll || !viewModel.revokingDeviceIDs.isEmpty)
                    .accessibilityIdentifier("linkedDevicesRevokeAllButton")
                    Text("settings.linkedDevices.revokeAll.message")
                        .font(.gradely(.footnote))
                        .foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, SettingsRowMetrics.inset)
                }
            }
        }
    }

    private func groupTitle(_ kind: WebConnectionKind) -> LocalizedStringKey {
        switch kind {
        case .browser: "settings.linkedDevices.activeSection"
        case .connector: "settings.linkedDevices.applications"
        case .unknown: "settings.linkedDevices.connections"
        }
    }

    private func deviceRow(_ device: LinkedWebDevice) -> some View {
        let isRevoking = viewModel.revokingDeviceIDs.contains(device.id)
        let expanded = expandedIDs.contains(device.id)

        return VStack(alignment: .leading, spacing: Spacing.xs + 2) {
            HStack(alignment: .center, spacing: Spacing.md) {
                if device.connectionKind == .connector,
                   let logo = AssistantLogo(host: device.connectorHost, verified: device.connectorVerified) {
                    logo.image(size: 23)
                        .frame(width: SettingsIcon.frameSize, height: SettingsIcon.frameSize)
                } else {
                    SettingsIcon(name: device.hugeiconName)
                }

                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: device.connectionKind == .connector ? device.browserName : device.browserAndDeviceTitle)
                        .font(.gradely(.body).weight(.semibold))
                        .foregroundStyle(.primary)

                    Text(verbatim: "\(AppL10n.string("settings.linkedDevices.lastActive")) · \(formattedTimestamp(device.lastActiveAt))")
                        .font(.gradely(.caption))
                        .foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                if isRevoking {
                    ProgressView()
                        .controlSize(.small)
                } else {
                    Menu {
                        Button(expanded ? "settings.linkedDevices.hide" : "settings.linkedDevices.details") {
                            if expanded { expandedIDs.remove(device.id) } else { expandedIDs.insert(device.id) }
                        }
                        Button(device.connectionKind == .browser
                               ? "settings.linkedDevices.revoke.button" : "settings.linkedDevices.disconnect",
                               role: .destructive) {
                            devicePendingRevoke = device
                        }
                        .accessibilityIdentifier("linkedDeviceRevoke-\(device.id)")
                    } label: {
                        SettingsRowMenuLabel()
                            .frame(minWidth: ControlMetrics.minHeight, minHeight: ControlMetrics.minHeight)
                    }
                    .disabled(viewModel.isRevokingAll)
                    .accessibilityLabel(Text(verbatim: device.browserAndDeviceTitle))
                    .accessibilityIdentifier("linkedDeviceMenu-\(device.id)")
                }
            }

            if expanded {
                VStack(alignment: .leading, spacing: Spacing.xs) {
                    if device.connectionKind == .connector {
                        Text(verbatim: device.browserAndDeviceTitle)
                    }
                    Text(verbatim: device.schoolName ?? device.studentName)
                    Text(verbatim: "\(AppL10n.string("settings.linkedDevices.firstLogin")) · \(formattedTimestamp(device.firstLoginAt))")
                }
                .font(.gradely(.footnote))
                .foregroundStyle(.secondary)
                .padding(.leading, SettingsIcon.frameSize + Spacing.md)
            }
        }
        .settingsRowInsets(vertical: Spacing.md)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("linkedDeviceRow-\(device.id)")
    }

    private func formattedTimestamp(_ date: Date) -> String {
        let time = date.formatted(Date.FormatStyle(date: .omitted, time: .shortened, locale: locale))
        return "\(SchoolDateFormatting.shortDate(date)) \(time)"
    }
}

// MARK: - Pairing Confirmation Sheet

private struct LinkWebDeviceConfirmationSheet: View {
    let approval: LinkedDevicesViewModel.PendingApproval
    let isApproving: Bool
    let errorMessage: String?
    let onApprove: () async -> Void
    let onCancel: () async -> Void
    let onDone: () -> Void
    let onUnlink: () async -> Void

    private var approvalTitle: String {
        let format: String
        switch approval.preview.connectionKind {
        case .connector: format = AppL10n.string("settings.linkedDevices.confirm.application")
        case .browser: format = AppL10n.string("settings.linkedDevices.confirm.browserTitle")
        default: format = AppL10n.string("settings.linkedDevices.confirm.connection")
        }
        return String(format: format, approval.preview.browserName)
    }

    var body: some View {
        ModalNavigationContainer {
            ZStack {
                SettingsBackground()

                if let confirmation = approval.confirmation {
                    confirmationCodeContent(confirmation)
                } else {
                    approvalContent
                }
            }
            .settingsModalNavigationChrome()
        }
        .gradelyMacSheetSize(minWidth: 440, idealWidth: 480, minHeight: 460, idealHeight: 540)
    }

    /// Shown after approving: the code the browser asks for.
    private func confirmationCodeContent(
        _ confirmation: LinkedDevicesViewModel.Confirmation
    ) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Spacing.xl) {
                SettingsModalHeader(title: "settings.linkedDevices.code.title") {
                    onDone()
                }

                Text("settings.linkedDevices.code.body")
                    .font(.gradely(.subheadline))
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)

                Text(verbatim: confirmation.displayCode)
                    .font(.gradely(.largeTitle).weight(.bold))
                    .monospacedDigit()
                    .frame(maxWidth: .infinity, alignment: .center)
                    .padding(.vertical, Spacing.md)
                    .textSelection(.disabled)
                    .accessibilityIdentifier("webPairingConfirmationCode")

                Label {
                    Text("settings.linkedDevices.code.warning")
                        .fixedSize(horizontal: false, vertical: true)
                } icon: {
                    GradelyIcon("alert-circle", size: 16)
                        .foregroundStyle(.orange)
                }
                .font(.gradely(.footnote))
                .foregroundStyle(.secondary)

                VStack(spacing: Spacing.md) {
                    Button {
                        onDone()
                    } label: {
                        Text("action.done")
                    }
                    .buttonStyle(PrimaryButtonStyle())
                    .accessibilityIdentifier("webPairingCodeDoneButton")

                    Button {
                        Task { await onUnlink() }
                    } label: {
                        Text("settings.linkedDevices.code.unlink")
                            .font(.gradely(.subheadline).weight(.semibold))
                            .foregroundStyle(.red)
                            .frame(maxWidth: .infinity, minHeight: ControlMetrics.minHeight)
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("webPairingCodeUnlinkButton")
                }
            }
            .padding(20)
            .frame(maxWidth: 520)
            .frame(maxWidth: .infinity)
        }
    }

    private var approvalContent: some View {
                ScrollView {
                    VStack(alignment: .leading, spacing: Spacing.xl) {
                        SettingsModalHeader(title: "settings.linkedDevices.confirm.title") {
                            Task { await onCancel() }
                        }
                        .disabled(isApproving)

                        VStack(alignment: .leading, spacing: Spacing.xs) {
                            HStack(spacing: Spacing.md) {
                                if approval.preview.connectionKind == .connector,
                                   let logo = AssistantLogo(host: approval.preview.connectorHost,
                                                            verified: approval.preview.connectorVerified) {
                                    logo.image(size: 38).frame(width: 52, height: 52)
                                } else {
                                    GradelyIcon(approval.preview.isConnector ? "ai-chat-02" : "laptop-phone-sync", size: 24)
                                        .foregroundStyle(Brand.primary)
                                        .frame(width: 52, height: 52)
                                        .background(Brand.primary.opacity(0.14), in: Circle())
                                }

                                VStack(alignment: .leading, spacing: 2) {
                                    Text(verbatim: approvalTitle)
                                        .font(.gradely(.title3).weight(.bold))
                                    if let host = approval.preview.connectorHost, !host.isEmpty {
                                        Text(verbatim: host)
                                            .font(.gradely(.subheadline).weight(.semibold))
                                            .foregroundStyle(approval.preview.isUnverifiedConnector ? Color.orange : Brand.primary)
                                            .textSelection(.enabled)
                                            .accessibilityIdentifier("webPairingConnectorHost")
                                    } else {
                                        Text(verbatim: approval.preview.deviceLabel)
                                            .font(.gradely(.subheadline))
                                            .foregroundStyle(.secondary)
                                    }
                                }
                            }
                        }

                        if let schoolSummary = approval.schoolSummary, !schoolSummary.isEmpty {
                            SettingsSurface {
                                SettingsValueRow(
                                    title: "settings.linkedDevices.confirm.account",
                                    value: schoolSummary
                                )
                            }
                        } else {
                            Text("settings.linkedDevices.error.missingSchool")
                                .foregroundStyle(.secondary)
                        }

                        if approval.preview.isUnverifiedConnector {
                            Label {
                                Text(verbatim: String(
                                    format: AppL10n.string("settings.linkedDevices.confirm.unverifiedConnector"),
                                    approval.preview.connectorHost ?? ""
                                ))
                                .fixedSize(horizontal: false, vertical: true)
                            } icon: {
                                GradelyIcon("alert-circle", size: 16)
                                    .foregroundStyle(.orange)
                            }
                            .font(.gradely(.footnote).weight(.semibold))
                            .accessibilityIdentifier("webPairingUnverifiedConnectorWarning")
                        }

                        if approval.openedFromLink {
                            Label {
                                Text("settings.linkedDevices.confirm.linkWarning")
                                    .fixedSize(horizontal: false, vertical: true)
                            } icon: {
                                GradelyIcon("alert-circle", size: 16)
                                    .foregroundStyle(.orange)
                            }
                            .font(.gradely(.footnote).weight(.semibold))
                            .accessibilityIdentifier("webPairingLinkWarning")
                        }

                        Label {
                            Text(approval.preview.connectionKind == .connector
                                 ? "settings.linkedDevices.confirm.appNote" : "settings.linkedDevices.confirm.securityNote")
                                .fixedSize(horizontal: false, vertical: true)
                        } icon: {
                            GradelyIcon("security-check", size: 16)
                                .foregroundStyle(Brand.primary)
                        }
                        .font(.gradely(.footnote))
                        .foregroundStyle(.secondary)

                        if let errorMessage, !errorMessage.isEmpty {
                            Label {
                                Text(verbatim: errorMessage)
                                    .fixedSize(horizontal: false, vertical: true)
                            } icon: {
                                GradelyIcon("alert-circle", size: 15)
                                    .foregroundStyle(.red)
                            }
                            .font(.gradely(.footnote))
                            .foregroundStyle(.red)
                        }

                        VStack(spacing: Spacing.md) {
                            Button {
                                Task { await onApprove() }
                            } label: {
                                if isApproving {
                                    ProgressView()
                                        .tint(Brand.onAccent)
                                } else {
                                    Text("settings.linkedDevices.confirm.approve")
                                }
                            }
                            .buttonStyle(PrimaryButtonStyle())
                            .disabled(isApproving || approval.schoolGeneration == nil)
                            .accessibilityIdentifier("approveWebDeviceButton")

                            Button {
                                Task { await onCancel() }
                            } label: {
                                Text("action.cancel")
                                    .font(.gradely(.subheadline).weight(.semibold))
                                    .foregroundStyle(.secondary)
                                    .frame(maxWidth: .infinity, minHeight: ControlMetrics.minHeight)
                            }
                            .buttonStyle(.plain)
                            .disabled(isApproving)
                            .accessibilityIdentifier("cancelWebDeviceButton")
                        }
                    }
                    .padding(20)
                    .frame(maxWidth: 520)
                    .frame(maxWidth: .infinity)
                }
    }
}

// MARK: - QR Camera Scanner Sheet

private struct QRDeviceScannerSheet: View {
    let onScan: (String) async -> Bool
    @Environment(\.dismiss) private var dismiss

    #if os(iOS)
    @State private var authorizationStatus: AVAuthorizationStatus = AVCaptureDevice.authorizationStatus(for: .video)
    @State private var isProcessingCode = false
    @State private var scanError: String?
    #endif

    var body: some View {
        NavigationStack {
            ZStack {
                SettingsBackground()
                scannerContent
            }
            .navigationTitle("settings.linkedDevices.linkAction")
            .gradelyNavigationTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("action.cancel") {
                        dismiss()
                    }
                }
            }
        }
        .gradelyMacSheetSize(minWidth: 420, idealWidth: 460, minHeight: 280, idealHeight: 340)
    }

    @ViewBuilder
    private var scannerContent: some View {
        #if os(iOS)
        switch authorizationStatus {
        case .authorized:
            ZStack {
                QRCameraPreviewView(isPaused: isProcessingCode) { code in
                    guard !isProcessingCode else { return }
                    isProcessingCode = true
                    scanError = nil
                    Task {
                        let accepted = await onScan(code)
                        if !accepted {
                            scanError = AppL10n.string("settings.linkedDevices.error.invalidQR")
                            try? await Task.sleep(for: .seconds(1.2))
                            isProcessingCode = false
                        }
                    }
                }
                .ignoresSafeArea()

                VStack(spacing: Spacing.lg) {
                    Spacer()

                    RoundedRectangle(cornerRadius: Radius.xl, style: .continuous)
                        .strokeBorder(Brand.primary, lineWidth: 3)
                        .frame(width: 248, height: 248)
                        .background(
                            RoundedRectangle(cornerRadius: Radius.xl, style: .continuous)
                                .fill(Color.black.opacity(0.08))
                        )

                    VStack(spacing: Spacing.xs) {
                        if isProcessingCode {
                            ProgressView()
                                .tint(.white)
                        }
                        Text(scanError ?? AppL10n.string("settings.linkedDevices.scanner.hint"))
                            .font(.gradely(.subheadline).weight(.medium))
                            .foregroundStyle(.white)
                            .multilineTextAlignment(.center)
                            .padding(.horizontal, Spacing.lg)
                            .padding(.vertical, Spacing.sm)
                            .background(.black.opacity(0.62), in: Capsule())
                    }

                    Spacer()
                }
                .padding(Spacing.xl)
            }
        case .notDetermined:
            VStack(spacing: Spacing.lg) {
                ProgressView()
                Text("settings.linkedDevices.scanner.requesting")
                    .font(.gradely(.subheadline))
                    .foregroundStyle(.secondary)
            }
            .task {
                let granted = await AVCaptureDevice.requestAccess(for: .video)
                authorizationStatus = granted ? .authorized : .denied
            }
        case .denied, .restricted:
            VStack(spacing: Spacing.lg) {
                GradelyIcon("camera-01", size: 32)
                    .foregroundStyle(.secondary)
                Text("settings.linkedDevices.scanner.deniedTitle")
                    .font(.gradely(.headline))
                Text("settings.linkedDevices.scanner.deniedMessage")
                    .font(.gradely(.subheadline))
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, Spacing.xl)
                Button("settings.notifications.permission.openSettings") {
                    if let url = URL(string: UIApplication.openSettingsURLString) {
                        UIApplication.shared.open(url)
                    }
                }
                .buttonStyle(.borderedProminent)
                .tint(Brand.primary)
            }
            .padding(Spacing.xl)
        @unknown default:
            EmptyView()
        }
        #else
        VStack(spacing: Spacing.md) {
            GradelyIcon("smart-phone-01", size: 28)
                .foregroundStyle(.secondary)
            Text("settings.linkedDevices.macHint")
                .font(.gradely(.subheadline))
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .padding(Spacing.xl)
        }
        #endif
    }
}

#if os(iOS)
private struct QRCameraPreviewView: UIViewControllerRepresentable {
    let isPaused: Bool
    let onCodeScanned: (String) -> Void

    func makeUIViewController(context: Context) -> QRScannerViewController {
        let controller = QRScannerViewController()
        controller.onCodeScanned = onCodeScanned
        return controller
    }

    func updateUIViewController(_ uiViewController: QRScannerViewController, context: Context) {
        uiViewController.onCodeScanned = onCodeScanned
        uiViewController.setPaused(isPaused)
    }
}

private final class QRScannerViewController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
    var onCodeScanned: ((String) -> Void)?
    private let captureSession = AVCaptureSession()
    private var previewLayer: AVCaptureVideoPreviewLayer?
    private var isPaused = false
    private let sessionQueue = DispatchQueue(label: "com.bukovinafilip.Gradely.qrscanner")

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black

        let layer = AVCaptureVideoPreviewLayer(session: captureSession)
        layer.videoGravity = .resizeAspectFill
        view.layer.addSublayer(layer)
        previewLayer = layer

        sessionQueue.async { [weak self] in
            self?.configureSession()
        }
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        previewLayer?.frame = view.bounds
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        sessionQueue.async { [captureSession] in
            if captureSession.isRunning {
                captureSession.stopRunning()
            }
        }
    }

    func setPaused(_ paused: Bool) {
        isPaused = paused
    }

    private func configureSession() {
        guard let videoDevice = AVCaptureDevice.default(for: .video),
              let videoInput = try? AVCaptureDeviceInput(device: videoDevice),
              captureSession.canAddInput(videoInput)
        else {
            return
        }
        captureSession.addInput(videoInput)

        let metadataOutput = AVCaptureMetadataOutput()
        guard captureSession.canAddOutput(metadataOutput) else { return }
        captureSession.addOutput(metadataOutput)
        metadataOutput.setMetadataObjectsDelegate(self, queue: .main)
        if metadataOutput.availableMetadataObjectTypes.contains(.qr) {
            metadataOutput.metadataObjectTypes = [.qr]
        }

        captureSession.startRunning()
    }

    func metadataOutput(
        _ output: AVCaptureMetadataOutput,
        didOutput metadataObjects: [AVMetadataObject],
        from connection: AVCaptureConnection
    ) {
        guard !isPaused,
              let readable = metadataObjects.first as? AVMetadataMachineReadableCodeObject,
              readable.type == .qr,
              let stringValue = readable.stringValue
        else {
            return
        }
        onCodeScanned?(stringValue)
    }
}
#endif
