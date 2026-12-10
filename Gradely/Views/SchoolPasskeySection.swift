import Observation
import SwiftUI

@MainActor
@Observable
final class SchoolPasskeysViewModel {
    private(set) var status: SchoolPasskeyStatus?
    private(set) var session: StoredSession?
    private(set) var isLoading = false
    private(set) var isCreating = false
    private(set) var removingIDs: Set<String> = []
    var errorMessage: String?

    private let repository: SchoolPasskeyRepository
    private let schoolRepository: SchoolRepository

    init(repository: SchoolPasskeyRepository, schoolRepository: SchoolRepository) {
        self.repository = repository
        self.schoolRepository = schoolRepository
    }

    /// Passkeys exist only for Bakaláři schools and when the server offers them.
    var isOffered: Bool {
        status?.available == true && (session?.provider ?? .bakalari) == .bakalari
    }

    var passkeys: [SchoolPasskey] {
        status?.passkeys ?? []
    }

    var currentPasskey: SchoolPasskey? {
        status?.passkey(for: session?.linkedAccountID)
    }

    /// Why this device cannot create a passkey, when it cannot.
    var createBlocker: LocalizedStringKey? {
        guard let session, session.linkedAccountID != nil else {
            return "settings.schoolPasskey.needsLink"
        }
        guard SchoolPasskeyRepository.hasPassword(session) else {
            return "settings.schoolPasskey.needsPassword"
        }
        return nil
    }

    var showsCreateButton: Bool {
        currentPasskey == nil
    }

    func refresh() async {
        session = try? schoolRepository.currentStoredSession()
        isLoading = true
        defer { isLoading = false }
        do {
            let fresh = try await repository.status()
            status = fresh
            // A device with the password parks a new sign-in as soon as the
            // user looks, instead of at the next check-in.
            if await repository.rearmIfWaiting(status: fresh, session: session) {
                status = (try? await repository.status()) ?? fresh
            }
        } catch {
            // Settings stay usable offline; the section just stays hidden.
            if status == nil { status = .unavailable }
        }
    }

    func create() async {
        guard !isCreating, let session else { return }
        isCreating = true
        defer { isCreating = false }
        do {
            _ = try await repository.create(for: session)
            status = try? await repository.status()
        } catch SchoolPasskeyError.cancelled {
            return
        } catch {
            errorMessage = message(for: error)
        }
    }

    func remove(_ passkey: SchoolPasskey) async {
        removingIDs.insert(passkey.id)
        defer { removingIDs.remove(passkey.id) }
        do {
            try await repository.delete(passkey)
            status = try? await repository.status()
        } catch {
            errorMessage = message(for: error)
        }
    }

    func clearError() {
        errorMessage = nil
    }

    private func message(for error: Error) -> String {
        (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
    }
}

/// Settings → Linked devices: a passkey that signs a new iPhone, iPad or Mac in
/// to the school without the school password.
struct SchoolPasskeySection: View {
    @Bindable var viewModel: SchoolPasskeysViewModel
    @State private var passkeyPendingRemoval: SchoolPasskey?

    var body: some View {
        // A VStack, not a Group: an empty Group would drop the .task below.
        VStack(alignment: .leading, spacing: 0) {
            if viewModel.isOffered {
                content
            }
        }
        .task {
            await viewModel.refresh()
        }
        .alert(
            "settings.schoolPasskey.title",
            isPresented: Binding(
                get: { viewModel.errorMessage != nil },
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

    private var content: some View {
        VStack(alignment: .leading, spacing: Spacing.md) {
            HStack {
                DetailSectionHeader(title: "settings.schoolPasskey.title")
                Spacer()
                if viewModel.isLoading {
                    ProgressView()
                        .controlSize(.small)
                }
            }

            Text("settings.schoolPasskey.message")
                .font(.gradely(.subheadline))
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, Spacing.xs)

            if !viewModel.passkeys.isEmpty {
                SettingsSurface(padding: 0) {
                    VStack(spacing: 0) {
                        ForEach(Array(viewModel.passkeys.enumerated()), id: \.element.id) { index, passkey in
                            if index > 0 {
                                SettingsRowDivider()
                            }
                            passkeyRow(passkey)
                        }
                    }
                }
            }

            if viewModel.showsCreateButton {
                Button {
                    Task { await viewModel.create() }
                } label: {
                    HStack(spacing: Spacing.sm) {
                        if viewModel.isCreating {
                            ProgressView()
                                .tint(Brand.onAccent)
                        } else {
                            GradelyIcon("key-01", size: 18)
                        }
                        Text("settings.schoolPasskey.create")
                    }
                }
                .buttonStyle(PrimaryButtonStyle())
                .disabled(viewModel.createBlocker != nil || viewModel.isCreating)
                .accessibilityIdentifier("schoolPasskeyCreateButton")

                if let blocker = viewModel.createBlocker {
                    Label {
                        Text(blocker)
                            .fixedSize(horizontal: false, vertical: true)
                    } icon: {
                        GradelyIcon("alert-02", size: 14)
                            .foregroundStyle(Color.gradelySystemOrange)
                    }
                    .font(.gradely(.footnote))
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, Spacing.xs)
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("schoolPasskeySection")
    }

    private func passkeyRow(_ passkey: SchoolPasskey) -> some View {
        let isRemoving = viewModel.removingIDs.contains(passkey.id)

        return HStack(alignment: .center, spacing: Spacing.md) {
            SettingsIcon(name: "key-01")

            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: rowTitle(passkey))
                    .font(.gradely(.body).weight(.semibold))
                    .foregroundStyle(.primary)

                Label {
                    Text(passkey.ready ? "settings.schoolPasskey.ready" : "settings.schoolPasskey.waiting")
                        .fixedSize(horizontal: false, vertical: true)
                } icon: {
                    Circle()
                        .fill(passkey.ready ? Color.green : Color.gradelySystemOrange)
                        .frame(width: 7, height: 7)
                }
                .labelStyle(StatusDotLabelStyle())
                .font(.gradely(.caption))
                .foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            if isRemoving {
                ProgressView()
                    .controlSize(.small)
            } else {
                Button(role: .destructive) {
                    passkeyPendingRemoval = passkey
                } label: {
                    Text("settings.schoolPasskey.remove")
                        .font(.gradely(.footnote).weight(.semibold))
                        .foregroundStyle(.red)
                        .padding(.horizontal, Spacing.sm + 2)
                        .padding(.vertical, 6)
                        .background(Color.red.opacity(0.10), in: Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("schoolPasskeyRemove-\(passkey.id)")
                // On the button, so the iPad/Mac popover points at it.
                .confirmationDialog(
                    "settings.schoolPasskey.remove.title",
                    isPresented: Binding(
                        get: { passkeyPendingRemoval?.id == passkey.id },
                        set: { if !$0 { passkeyPendingRemoval = nil } }
                    ),
                    titleVisibility: .visible
                ) {
                    Button("settings.schoolPasskey.remove.confirm", role: .destructive) {
                        passkeyPendingRemoval = nil
                        Task { await viewModel.remove(passkey) }
                    }
                    .accessibilityIdentifier("schoolPasskeyRemoveConfirmButton")
                    Button("action.cancel", role: .cancel) {
                        passkeyPendingRemoval = nil
                    }
                } message: {
                    Text("settings.schoolPasskey.remove.message")
                }
            }
        }
        .settingsRowInsets(vertical: Spacing.md)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("schoolPasskeyRow-\(passkey.id)")
    }

    private func rowTitle(_ passkey: SchoolPasskey) -> String {
        let parts = [passkey.displayName, passkey.schoolName]
            .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
        return parts.isEmpty ? AppL10n.string("settings.schoolPasskey.rowTitle") : parts.joined(separator: " · ")
    }
}

private struct StatusDotLabelStyle: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            configuration.icon
                .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + 3 }
            configuration.title
        }
    }
}
