import Observation
import SwiftUI

@MainActor
@Observable
final class SchoolPasskeysViewModel {
    private(set) var status: SchoolPasskeyStatus?
    private(set) var schoolID: String?
    private(set) var canPrepareSchool = false
    private(set) var isLoading = false
    private(set) var refreshFailed = false
    private(set) var isCreating = false
    private(set) var removingID: String?
    @ObservationIgnored private var refreshID = UUID()
    var errorMessage: String?

    private let repository: SchoolPasskeyRepository
    private let schoolRepository: SchoolRepository

    init(repository: SchoolPasskeyRepository, schoolRepository: SchoolRepository) {
        self.repository = repository
        self.schoolRepository = schoolRepository
    }

    /// The server offers passkeys to this person, and the school is Bakaláři.
    var isOffered: Bool {
        status?.available == true
    }

    var passkeys: [GradeyPasskey] {
        status?.passkeys ?? []
    }

    var signIns: [SchoolSignInSlot] {
        let slots = status?.signIns ?? []
        guard let current = activeSchool else { return slots }
        return [current] + slots.filter { $0.id != current.id }
    }

    var activeSchool: SchoolSignInSlot? {
        status?.signIn(for: schoolID)
    }

    var hasAppPasskey: Bool { passkeys.contains(where: \.isFromApp) }

    var needsAttention: Bool {
        refreshFailed || (!passkeys.isEmpty && activeSchool?.ready != true)
    }

    var overviewLabel: String {
        if refreshFailed { return AppL10n.string("settings.schoolPasskey.unverified") }
        if passkeys.isEmpty { return AppL10n.string("settings.schoolPasskey.setup") }
        if !hasAppPasskey { return AppL10n.string("settings.schoolPasskey.webOnly") }
        return needsAttention
            ? AppL10n.string("settings.schoolPasskey.nextStep")
            : AppL10n.string("settings.schoolPasskey.active")
    }

    var isBusy: Bool { isLoading || isCreating || removingID != nil }

    /// The overview only reads status. Opening the detail can also prepare a
    /// school sign-in. Ignore an older response after a school change.
    func refresh(prepareSchool: Bool = false) async {
        guard !isCreating, removingID == nil else { return }
        let id = UUID()
        refreshID = id
        let session = try? schoolRepository.currentStoredSession()
        if schoolID != session?.linkedAccountID {
            status = nil
            refreshFailed = false
        }
        schoolID = session?.linkedAccountID
        canPrepareSchool = SchoolPasskeyRepository.canPark(session)
        guard (session?.provider ?? .bakalari) == .bakalari else {
            status = .unavailable
            refreshFailed = false
            isLoading = false
            return
        }
        isLoading = true
        defer { if id == refreshID { isLoading = false } }
        do {
            var fresh = try await repository.status()
            guard id == refreshID, !Task.isCancelled else { return }
            if prepareSchool, fresh.hasPasskey,
               fresh.signIn(for: session?.linkedAccountID)?.ready == false,
               await repository.armIfNeeded(session: session, force: true) {
                fresh = try await repository.status()
            }
            guard id == refreshID, !Task.isCancelled else { return }
            status = fresh
            refreshFailed = false
        } catch {
            guard id == refreshID, !Task.isCancelled else { return }
            refreshFailed = true
        }
    }

    func create() async {
        guard isOffered, !hasAppPasskey, !isBusy, !refreshFailed else { return }
        isCreating = true
        do {
            try await repository.create(for: schoolRepository.currentStoredSession())
        } catch SchoolPasskeyError.cancelled {
            isCreating = false
            return
        } catch {
            errorMessage = message(for: error)
        }
        isCreating = false
        await refresh()
    }

    func remove(_ passkey: GradeyPasskey) async {
        guard !isBusy, !refreshFailed else { return }
        removingID = passkey.id
        do {
            try await repository.delete(passkey)
        } catch {
            errorMessage = message(for: error)
        }
        removingID = nil
        await refresh()
    }

    func clearError() {
        errorMessage = nil
    }

    private func message(for error: Error) -> String {
        (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
    }
}

/// The key belongs to Gradey ID; readiness belongs to each linked school.
struct SchoolPasskeySection: View {
    @Bindable var viewModel: SchoolPasskeysViewModel
    let openServices: () -> Void
    @Environment(\.locale) private var locale
    @State private var passkeyPendingRemoval: GradeyPasskey?
    @State private var showingExplanation = false

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.xl) {
            if viewModel.refreshFailed {
                Label {
                    Text("settings.schoolPasskey.unverified")
                } icon: {
                    GradelyIcon("alert-circle", size: 18)
                }
                .font(.gradely(.headline))
                .foregroundStyle(.secondary)
                retryButton
            } else if viewModel.isOffered {
                if viewModel.passkeys.isEmpty {
                    introduction
                } else {
                    management
                }
            }
        }
        .frame(maxWidth: 520, alignment: .leading)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("schoolPasskeySection")
        .task { await viewModel.refresh(prepareSchool: true) }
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

    private var introduction: some View {
        VStack(spacing: Spacing.xl) {
            ZStack {
                ForEach([68, 86, 104], id: \.self) { side in
                    Circle().stroke(Brand.primary.opacity(0.15), lineWidth: 1)
                        .frame(width: CGFloat(side), height: CGFloat(side))
                }
                GradelyIcon("key-01", size: 38)
                    .foregroundStyle(Brand.primary)
                    .frame(width: 68, height: 68)
                    .background(Brand.primary.opacity(0.08), in: Circle())
            }
            .accessibilityHidden(true)
            VStack(spacing: Spacing.sm) {
                Text("settings.schoolPasskey.title")
                    .font(.gradelyDisplay(size: 30))
                    .accessibilityAddTraits(.isHeader)
                Text("settings.schoolPasskey.intro")
                    .font(.gradely(.body))
                    .foregroundStyle(.secondary)
            }
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)

            VStack(spacing: 0) {
                benefit("browser", "settings.schoolPasskey.web", "settings.schoolPasskey.webDetail")
                SettingsRowDivider()
                benefit("laptop-phone-sync", "settings.schoolPasskey.device", "settings.schoolPasskey.deviceDetail")
                SettingsRowDivider()
                benefit("security-lock", "settings.schoolPasskey.private", "settings.schoolPasskey.privateDetail")
            }
            .padding(.vertical, Spacing.md)

            VStack(spacing: Spacing.sm) {
                Button {
                    Task { await viewModel.create() }
                } label: {
                    HStack(spacing: Spacing.sm) {
                        if viewModel.isCreating {
                            ProgressView().tint(Brand.onAccent)
                        } else {
                            GradelyIcon("key-01", size: 18)
                        }
                        Text("settings.schoolPasskey.create")
                    }
                }
                .buttonStyle(PrimaryButtonStyle())
                .disabled(viewModel.isBusy)
                .accessibilityIdentifier("schoolPasskeyCreateButton")

                Button("settings.schoolPasskey.explain") { showingExplanation = true }
                    .buttonStyle(.plain)
                    .foregroundStyle(Brand.primary)
                    .font(.gradely(.subheadline).weight(.medium))
                    .frame(minHeight: ControlMetrics.minHeight)
                    .alert("settings.schoolPasskey.title", isPresented: $showingExplanation) {
                        Button("action.ok", role: .cancel) {}
                    } message: { Text("settings.schoolPasskey.message") }
            }
        }
        .frame(maxWidth: .infinity)
    }

    private func benefit(_ icon: String, _ title: LocalizedStringKey, _ message: LocalizedStringKey) -> some View {
        SettingsActionRow(title: title, message: message, iconName: icon, accessory: .none)
            .padding(.vertical, Spacing.md)
            .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var management: some View {
        Text("settings.schoolPasskey.title")
            .font(.gradelyDisplay(size: 30))
            .accessibilityAddTraits(.isHeader)
        ForEach(viewModel.passkeys) { passkey in
            passkeyRow(passkey)
        }
        if !viewModel.hasAppPasskey {
            Button("settings.schoolPasskey.create") { Task { await viewModel.create() } }
                .buttonStyle(PrimaryButtonStyle())
                .disabled(viewModel.isBusy)
                .accessibilityIdentifier("schoolPasskeyCreateButton")
        }
        VStack(alignment: .leading, spacing: Spacing.md) {
            DetailSectionHeader(title: "settings.schoolPasskey.schoolHeading")
            SettingsSurface(padding: 0) {
                ForEach(viewModel.signIns) { signIn in
                    signInRow(signIn)
                }
            }
            if viewModel.activeSchool == nil {
                Text("settings.schoolPasskey.needsLink")
                    .font(.gradely(.subheadline))
                    .foregroundStyle(.secondary)
                Button("settings.destination.connected.title", action: openServices)
                    .tint(Brand.primary)
            } else if viewModel.signIns.contains(where: { !$0.ready }) {
                retryButton
            }
        }
        if let only = viewModel.passkeys.first, viewModel.passkeys.count == 1 {
            SettingsSurface(padding: 0) {
                removeButton(only)
            }
        }
    }

    private var retryButton: some View {
        Button {
            Task { await viewModel.refresh(prepareSchool: true) }
        } label: {
            HStack {
                if viewModel.isLoading { ProgressView().controlSize(.small) }
                Text("settings.schoolPasskey.retry")
                    .font(.gradely(.subheadline).weight(.semibold))
            }
            .foregroundStyle(Brand.primary)
            .frame(minHeight: ControlMetrics.minHeight)
        }
        .buttonStyle(.plain)
        .disabled(viewModel.isBusy)
        .accessibilityIdentifier("schoolPasskeyRefreshButton")
    }

    private func formatted(_ date: Date) -> String {
        date.formatted(Date.FormatStyle(date: .abbreviated, time: .shortened, locale: locale))
    }

    private func passkeyRow(_ passkey: GradeyPasskey) -> some View {
        VStack(alignment: .leading, spacing: Spacing.sm) {
            HStack(alignment: .top, spacing: Spacing.md) {
                SettingsIcon(name: "checkmark-circle-02", size: 22)
                VStack(alignment: .leading, spacing: Spacing.xs) {
                    Text(passkey.isFromApp ? "settings.schoolPasskey.keyActive" : "settings.schoolPasskey.webOnly")
                        .font(.gradely(.title3).weight(.bold))
                        .foregroundStyle(.primary)
                    Text(passkey.isFromApp ? "settings.schoolPasskey.fromApp" : "settings.schoolPasskey.fromWeb")
                    Text(verbatim: String(format: AppL10n.string("settings.schoolPasskey.created"),
                                          formatted(passkey.createdAt)))
                    if let last = passkey.lastUsedAt {
                        Text(verbatim: String(format: AppL10n.string("settings.schoolPasskey.lastUsed"),
                                              formatted(last)))
                    }
                }
                .font(.gradely(.subheadline))
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            }
            if viewModel.passkeys.count > 1 { removeButton(passkey) }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("schoolPasskeyRow-\(passkey.id)")
    }

    private func removeButton(_ passkey: GradeyPasskey) -> some View {
        Button(role: .destructive) {
            passkeyPendingRemoval = passkey
        } label: {
            SettingsActionRow(title: "settings.schoolPasskey.remove", iconName: "key-01", tint: .red,
                              accessory: viewModel.removingID == passkey.id ? .progress : .none)
                .settingsRowInsets(vertical: Spacing.md)
        }
        .buttonStyle(.plain)
        .disabled(viewModel.isBusy)
        .accessibilityIdentifier("schoolPasskeyRemove-\(passkey.id)")
        .confirmationDialog(
            "settings.schoolPasskey.remove.title",
            isPresented: Binding(
                get: { passkeyPendingRemoval?.id == passkey.id },
                set: { if !$0 { passkeyPendingRemoval = nil } }
            ),
            titleVisibility: .visible
        ) {
            Button("settings.schoolPasskey.remove.confirm", role: .destructive) {
                Task { await viewModel.remove(passkey) }
            }
            .accessibilityIdentifier("schoolPasskeyRemoveConfirmButton")
            Button("action.cancel", role: .cancel) {}
        } message: {
            Text(verbatim: String(format: AppL10n.string("settings.schoolPasskey.remove.message"),
                                  formatted(passkey.createdAt)))
        }
    }

    /// Whether a new browser or device can sign in to this school account now.
    private func signInRow(_ signIn: SchoolSignInSlot) -> some View {
        HStack(alignment: .top, spacing: Spacing.md) {
            SettingsIcon(name: "mortarboard-02")

            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: signInTitle(signIn))
                    .font(.gradely(.body).weight(.semibold))
                    .foregroundStyle(.primary)

                if signIn.ready {
                    Text("settings.schoolPasskey.ready")
                        .foregroundStyle(.secondary)
                } else {
                    Label {
                        Text("settings.schoolPasskey.nextStep")
                    } icon: {
                        GradelyIcon("clock-01", size: 15)
                    }
                    .foregroundStyle(Color.gradelySystemOrange)
                    .padding(.top, Spacing.sm)
                    Text(signIn.id == viewModel.schoolID && viewModel.canPrepareSchool
                         ? "settings.schoolPasskey.preparing" : "settings.schoolPasskey.waiting")
                        .foregroundStyle(.secondary)
                }
            }
            .font(.gradely(.subheadline))
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .settingsRowInsets(vertical: Spacing.md)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("schoolSignInRow-\(signIn.linkedAccountID)")
    }

    private func signInTitle(_ signIn: SchoolSignInSlot) -> String {
        let parts = [signIn.displayName, signIn.schoolName]
            .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
        return parts.isEmpty ? AppL10n.string("settings.schoolPasskey.signInTitle") : parts.joined(separator: " · ")
    }
}
