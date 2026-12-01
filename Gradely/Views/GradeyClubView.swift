import SwiftUI

/// The Gradey Club page in Settings: your invite, your levels, the friends
/// you invited, the perks to pick and a field for a friend's code.
struct GradeyClubSettingsDetail: View {
    @Bindable var store: GradeyClubStore
    let isGuestMode: Bool
    let onLeaveGuestMode: () -> Void

    @State private var codeDraft = ""
    @State private var didCopyCode = false
    @FocusState private var isCodeFieldFocused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.xl) {
            hero

            if isGuestMode || !store.isSignedIn {
                signInPrompt
            } else if let status = store.status {
                inviteSection(status)
                levelsSection(status)
                if store.isMember {
                    lookSection
                }
                friendsSection(status)
                joinSection(status)
            } else if store.isLoading {
                ProgressView()
                    .frame(maxWidth: .infinity, minHeight: 120)
            } else {
                loadFailed
            }
        }
        .task { await store.refresh(force: true) }
        .onAppear {
            if let pending = store.pendingCode, codeDraft.isEmpty {
                codeDraft = pending
            }
        }
        .accessibilityIdentifier("gradeyClubDetail")
    }

    // MARK: Hero

    private var hero: some View {
        VStack(alignment: .leading, spacing: Spacing.sm) {
            HStack(spacing: Spacing.sm) {
                GradelyIcon("crown", size: 24)
                    .foregroundStyle(Brand.primary)
                Text(verbatim: "Gradey Club")
                    .font(.gradelyDisplay(size: 30))
                    .accessibilityAddTraits(.isHeader)
                if store.isMember {
                    GradeyClubBadge()
                }
            }

            Text(verbatim: heroMessage)
                .font(.gradely(.subheadline))
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("gradeyClubStatusLine")
        }
        .padding(.horizontal, Spacing.xs)
    }

    private var heroMessage: String {
        guard store.isMember else { return AppL10n.string("club.hero.notMember") }
        return String(
            format: AppL10n.string("club.hero.member"),
            locale: AppLanguageOverride.locale,
            store.level,
            GradeyClub.levelThresholds.count
        )
    }

    private var signInPrompt: some View {
        SettingsSurface {
            VStack(alignment: .leading, spacing: Spacing.md) {
                Text("club.signIn.message")
                    .font(.gradely(.subheadline))
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)

                if isGuestMode {
                    Button(action: onLeaveGuestMode) {
                        GradelyLabel("gradey.guest.accountSection.action", systemImage: "person.crop.circle.badge.checkmark")
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.bordered)
                    .tint(Brand.primary)
                    .accessibilityIdentifier("gradeyClubSignInButton")
                }
            }
        }
    }

    private var loadFailed: some View {
        SettingsSurface {
            VStack(alignment: .leading, spacing: Spacing.md) {
                Text(verbatim: store.loadErrorMessage ?? AppL10n.string("gradey.account.error.requestFailed"))
                    .font(.gradely(.subheadline))
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)

                Button {
                    Task { await store.refresh(force: true) }
                } label: {
                    Text("club.retry")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.bordered)
                .tint(Brand.primary)
            }
        }
    }

    // MARK: Invite

    private func inviteSection(_ status: GradeyClubStatus) -> some View {
        VStack(alignment: .leading, spacing: Spacing.md) {
            DetailSectionHeader(title: "club.invite.title")

            SettingsSurface {
                VStack(alignment: .leading, spacing: Spacing.lg) {
                    HStack(alignment: .center, spacing: Spacing.md) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("club.invite.codeLabel")
                                .font(.gradely(.caption))
                                .foregroundStyle(.secondary)
                            Text(verbatim: status.code)
                                .font(.gradely(size: 34, weight: .bold))
                                .kerning(5)
                                .monospacedDigit()
                                .textSelection(.enabled)
                                .accessibilityLabel(Text(verbatim: status.code.map(String.init).joined(separator: " ")))
                                .accessibilityIdentifier("gradeyClubCode")
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)

                        Button {
                            copy(status.code)
                        } label: {
                            GradelyLabel(
                                LocalizedStringKey(didCopyCode ? "club.invite.copied" : "club.invite.copy"),
                                systemImage: didCopyCode ? "checkmark" : "copy-01"
                            )
                                .font(.gradely(.subheadline).weight(.semibold))
                        }
                        .buttonStyle(.bordered)
                        .tint(Brand.primary)
                        .accessibilityIdentifier("gradeyClubCopyButton")
                    }

                    if let url = status.inviteURL {
                        ShareLink(
                            item: url,
                            subject: Text(verbatim: "Gradey Club"),
                            message: Text(verbatim: shareMessage(code: status.code))
                        ) {
                            GradelyLabel("club.invite.share", systemImage: "share-08")
                                .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(PrimaryButtonStyle())
                        .accessibilityIdentifier("gradeyClubShareButton")
                    }

                    Text("club.invite.howItWorks")
                        .font(.gradely(.footnote))
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    private func shareMessage(code: String) -> String {
        String(format: AppL10n.string("club.invite.shareMessage"), locale: AppLanguageOverride.locale, code)
    }

    // MARK: Levels

    private func levelsSection(_ status: GradeyClubStatus) -> some View {
        VStack(alignment: .leading, spacing: Spacing.md) {
            DetailSectionHeader(title: "club.levels.title")

            SettingsSurface(padding: 0) {
                VStack(spacing: 0) {
                    ForEach(Array(GradeyClub.levelThresholds.enumerated()), id: \.offset) { index, threshold in
                        if index > 0 { SettingsRowDivider() }
                        levelRow(level: index + 1, threshold: threshold, status: status)
                    }
                }
            }

            if let missing = GradeyClub.invitesToNextLevel(qualifiedInvites: status.qualifiedInvites, level: store.level) {
                Text(verbatim: RecapText.plural("club.levels.next", missing))
                    .font(.gradely(.footnote))
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, Spacing.xs)
                    .accessibilityIdentifier("gradeyClubNextLevel")
            }
        }
    }

    private func levelRow(level: Int, threshold: Int, status: GradeyClubStatus) -> some View {
        let isUnlocked = store.level >= level
        let perksKey = "club.levels.\(level).perks"
        return HStack(alignment: .top, spacing: Spacing.md) {
            SettingsIcon(
                name: isUnlocked ? "checkmark-circle-02" : "square-lock-02",
                color: isUnlocked ? Brand.primary : Color.secondary
            )

            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: RecapText.plural("club.levels.friends", threshold))
                    .font(.gradely(.body).weight(.medium))
                    .foregroundStyle(.primary)
                Text(verbatim: AppL10n.string(String.LocalizationValue(perksKey)))
                    .font(.gradely(.caption))
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            if !isUnlocked {
                Text(verbatim: "\(min(status.qualifiedInvites, threshold))/\(threshold)")
                    .font(.gradely(.subheadline).weight(.semibold))
                    .monospacedDigit()
                    .foregroundStyle(.secondary)
            }
        }
        .settingsRowInsets(vertical: Spacing.md)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("gradeyClubLevel-\(level)")
    }

    // MARK: Look

    private var lookSection: some View {
        VStack(alignment: .leading, spacing: Spacing.md) {
            DetailSectionHeader(title: "club.look.title")

            SettingsSurface {
                VStack(alignment: .leading, spacing: Spacing.lg) {
                    #if os(iOS)
                    themePicker(
                        title: "club.look.icon",
                        selection: store.selectedIcon,
                        identifier: "gradeyClubIcon",
                        select: store.selectIcon
                    ) { theme in
                        iconSwatch(theme)
                    }
                    #else
                    themePicker(
                        title: "club.look.dockIcon",
                        selection: store.selectedIcon,
                        identifier: "gradeyClubIcon",
                        select: store.selectIcon
                    ) { theme in
                        iconSwatch(theme)
                    }
                    #endif

                    Divider()

                    themePicker(
                        title: "club.look.accent",
                        selection: store.selectedAccent,
                        identifier: "gradeyClubAccent",
                        select: store.selectAccent
                    ) { theme in
                        colourSwatch(theme)
                    }

                    VStack(alignment: .leading, spacing: Spacing.sm) {
                        perkLine("club.perk.badge", icon: "medal-01")
                        perkLine("club.perk.earlyAccess", icon: "rocket-01")
                        perkLine("club.perk.recap", icon: "sparkles")
                    }
                }
            }
        }
    }

    private func themePicker<Swatch: View>(
        title: LocalizedStringKey,
        selection: ClubTheme?,
        identifier: String,
        select: @escaping (ClubTheme?) -> Void,
        @ViewBuilder swatch: @escaping (ClubTheme?) -> Swatch
    ) -> some View {
        VStack(alignment: .leading, spacing: Spacing.sm) {
            Text(title)
                .font(.gradely(.subheadline).weight(.semibold))

            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: Spacing.md) {
                    ForEach([nil] + ClubTheme.allCases.map(Optional.some), id: \.self) { theme in
                        let isUnlocked = theme.map(store.isUnlocked) ?? true
                        // A pick that's locked again falls back to the default.
                        let isSelected = isUnlocked && theme == selection.flatMap { store.isUnlocked($0) ? $0 : nil }
                        Button {
                            select(theme)
                        } label: {
                            VStack(spacing: Spacing.xs) {
                                swatch(theme)
                                    .overlay {
                                        if !isUnlocked {
                                            GradelyIcon("square-lock-02", size: 16)
                                                .foregroundStyle(.white)
                                                .padding(6)
                                                .background(.black.opacity(0.55), in: Circle())
                                        }
                                    }
                                    .overlay {
                                        RoundedRectangle(cornerRadius: 16, style: .continuous)
                                            .strokeBorder(Brand.primary, lineWidth: isSelected ? 3 : 0)
                                            .padding(-4)
                                    }
                                Text(verbatim: theme?.localizedTitle ?? AppL10n.string("club.theme.default"))
                                    .font(.gradely(.caption).weight(isSelected ? .semibold : .regular))
                                    .foregroundStyle(isUnlocked ? Color.primary : Color.secondary)
                                    .lineLimit(1)
                            }
                            .padding(.vertical, 6)
                            .padding(.horizontal, 4)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .disabled(!isUnlocked)
                        .accessibilityLabel(Text(verbatim: theme?.localizedTitle ?? AppL10n.string("club.theme.default")))
                        .accessibilityValue(Text(verbatim: isUnlocked ? (isSelected ? AppL10n.string("club.look.selected") : "") : AppL10n.string("club.look.locked")))
                        .accessibilityAddTraits(isSelected ? .isSelected : [])
                        .accessibilityIdentifier("\(identifier)-\(theme?.rawValue ?? "default")")
                    }
                }
                .padding(.horizontal, 4)
            }
        }
    }

    private func iconSwatch(_ theme: ClubTheme?) -> some View {
        Image(theme?.previewImageName ?? (ChristmasSeason.isActive ? "ClubIconPreviewChristmas" : "ClubIconPreviewDefault"))
            .resizable()
            .interpolation(.high)
            .frame(width: 60, height: 60)
            .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
            .saturation(theme.map(store.isUnlocked) ?? true ? 1 : 0.35)
    }

    private func colourSwatch(_ theme: ClubTheme?) -> some View {
        let colours = theme.map { [$0.primary, $0.secondary] } ?? [Brand.defaultPrimary, Brand.defaultSecondary]
        return LinearGradient(colors: colours, startPoint: .topLeading, endPoint: .bottomTrailing)
            .frame(width: 60, height: 60)
            .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
            .saturation(theme.map(store.isUnlocked) ?? true ? 1 : 0.35)
    }

    private func perkLine(_ title: LocalizedStringKey, icon: String) -> some View {
        Label {
            Text(title)
                .fixedSize(horizontal: false, vertical: true)
        } icon: {
            GradelyIcon(icon, size: 15)
                .foregroundStyle(Brand.primary)
        }
        .font(.gradely(.subheadline))
    }

    // MARK: Friends

    private func friendsSection(_ status: GradeyClubStatus) -> some View {
        VStack(alignment: .leading, spacing: Spacing.md) {
            DetailSectionHeader(title: "club.friends.title")

            if status.invites.isEmpty {
                Text("club.friends.empty")
                    .font(.gradely(.subheadline))
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, Spacing.xs)
                    .accessibilityIdentifier("gradeyClubFriendsEmpty")
            } else {
                SettingsSurface(padding: 0) {
                    VStack(spacing: 0) {
                        ForEach(Array(status.invites.enumerated()), id: \.offset) { index, referral in
                            if index > 0 { SettingsRowDivider() }
                            friendRow(referral)
                        }
                    }
                }
            }
        }
    }

    private func friendRow(_ referral: GradeyClubReferral) -> some View {
        HStack(spacing: Spacing.md) {
            SettingsIcon(
                name: referral.status == .qualified ? "user-love-01" : "hourglass",
                color: referral.status == .qualified ? Brand.primary : Color.secondary
            )
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: joinedText(referral))
                    .font(.gradely(.body).weight(.medium))
                Text(verbatim: rewardText(referral))
                    .font(.gradely(.caption))
                    .foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .settingsRowInsets()
        .accessibilityElement(children: .combine)
    }

    private func joinedText(_ referral: GradeyClubReferral) -> String {
        guard let joinedAt = referral.joinedAt else { return AppL10n.string("club.friends.friend") }
        return String(format: AppL10n.string("club.friends.joined"), locale: AppLanguageOverride.locale, SchoolDateFormatting.shortDate(joinedAt))
    }

    private func rewardText(_ referral: GradeyClubReferral) -> String {
        switch referral.status {
        case .qualified:
            return AppL10n.string("club.friends.counted")
        case .pending, .void:
            guard let rewardsAt = referral.rewardsAt else { return AppL10n.string("club.friends.waiting") }
            return String(format: AppL10n.string("club.friends.rewardOn"), locale: AppLanguageOverride.locale, SchoolDateFormatting.shortDate(rewardsAt))
        }
    }

    // MARK: Join

    @ViewBuilder
    private func joinSection(_ status: GradeyClubStatus) -> some View {
        if let joined = status.joinedViaInvite, joined.status != .void {
            VStack(alignment: .leading, spacing: Spacing.md) {
                DetailSectionHeader(title: "club.join.title")
                SettingsSurface {
                    Label {
                        Text(verbatim: joinedViaInviteText(joined))
                            .fixedSize(horizontal: false, vertical: true)
                    } icon: {
                        GradelyIcon(joined.status == .qualified ? "checkmark-circle-02" : "hourglass", size: 16)
                            .foregroundStyle(Brand.primary)
                    }
                    .font(.gradely(.subheadline))
                    .accessibilityIdentifier("gradeyClubJoinedViaInvite")
                }
            }
        } else if status.canRedeem {
            VStack(alignment: .leading, spacing: Spacing.md) {
                DetailSectionHeader(title: "club.join.title")
                SettingsSurface {
                    VStack(alignment: .leading, spacing: Spacing.md) {
                        Text("club.join.message")
                            .font(.gradely(.subheadline))
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)

                        GradeyClubCodeField(code: $codeDraft, isFocused: $isCodeFieldFocused) {
                            redeem()
                        }

                        if let message = store.redeemErrorMessage {
                            Text(verbatim: message)
                                .font(.gradely(.caption))
                                .foregroundStyle(.red)
                                .fixedSize(horizontal: false, vertical: true)
                                .accessibilityIdentifier("gradeyClubRedeemError")
                        }

                        Button {
                            redeem()
                        } label: {
                            if store.isRedeeming {
                                ProgressView()
                                    .frame(maxWidth: .infinity)
                            } else {
                                Text("club.join.action")
                                    .fontWeight(.semibold)
                                    .frame(maxWidth: .infinity)
                            }
                        }
                        .buttonStyle(.bordered)
                        .tint(Brand.primary)
                        .disabled(GradeyClub.extractCode(from: codeDraft) == nil || store.isRedeeming)
                        .accessibilityIdentifier("gradeyClubRedeemButton")
                    }
                }
            }
        } else if let message = store.redeemErrorMessage {
            Text(verbatim: message)
                .font(.gradely(.footnote))
                .foregroundStyle(.secondary)
                .padding(.horizontal, Spacing.xs)
        }
    }

    private func joinedViaInviteText(_ referral: GradeyClubReferral) -> String {
        if referral.status == .qualified {
            return AppL10n.string("club.join.done")
        }
        let date = referral.rewardsAt.map { SchoolDateFormatting.shortDate($0) } ?? ""
        return String(format: AppL10n.string("club.join.pending"), locale: AppLanguageOverride.locale, date)
    }

    private func redeem() {
        guard !codeDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        isCodeFieldFocused = false
        Task {
            if await store.redeem(codeDraft) {
                codeDraft = ""
            }
        }
    }

    private func copy(_ value: String) {
        #if os(iOS)
        UIPasteboard.general.string = value
        #elseif os(macOS)
        let pasteboard = NSPasteboard.general
        pasteboard.clearContents()
        pasteboard.setString(value, forType: .string)
        #endif
        didCopyCode = true
        Task {
            try? await Task.sleep(for: .seconds(2))
            didCopyCode = false
        }
    }
}

/// Six-character code field shared by the Club page and setup.
struct GradeyClubCodeField: View {
    @Binding var code: String
    var isFocused: FocusState<Bool>.Binding
    let onSubmit: () -> Void

    var body: some View {
        TextField("club.join.placeholder", text: $code)
            .focused(isFocused)
            .font(.gradely(size: 22, weight: .bold))
            .kerning(3)
            .gradelyTextInputAutocapitalization(.characters)
            .autocorrectionDisabled()
            .submitLabel(.join)
            .gradelyBorderlessTextFields()
            .padding(.horizontal, Spacing.md)
            .frame(minHeight: ControlMetrics.fieldHeight)
            .background(Color.gradelyTertiaryFill, in: RoundedRectangle(cornerRadius: Radius.sm, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: Radius.sm, style: .continuous)
                    .strokeBorder(
                        isFocused.wrappedValue ? Brand.primary.opacity(0.65) : Color.primary.opacity(0.06),
                        lineWidth: isFocused.wrappedValue ? 1.5 : 1
                    )
            }
            .onSubmit(onSubmit)
            .accessibilityIdentifier("gradeyClubCodeField")
    }
}

/// The small "Club" capsule next to a member's name.
struct GradeyClubBadge: View {
    var body: some View {
        HStack(spacing: 3) {
            GradelyIcon("crown", size: 11)
            Text(verbatim: "Club")
        }
        .font(.gradely(.caption2).weight(.bold))
        .foregroundStyle(Brand.onAccent)
        .padding(.horizontal, 7)
        .padding(.vertical, 3)
        .background(Brand.gradient, in: Capsule())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: "Gradey Club"))
        .accessibilityIdentifier("gradeyClubBadge")
    }
}
