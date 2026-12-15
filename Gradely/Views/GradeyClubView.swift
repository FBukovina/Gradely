import SwiftUI

/// The Gradey Club page in Settings: the member card, the invite, this
/// month's icon, every Club icon, the levels, the friends you invited, Club
/// notifications and a field for a friend's code.
struct GradeyClubSettingsDetail: View {
    @Bindable var store: GradeyClubStore
    let recapStore: RecapStore?
    let isGuestMode: Bool
    let onLeaveGuestMode: () -> Void

    private enum IconGroup: Hashable {
        case classic, waves, monthly

        init(icon: ClubAppIcon?) {
            if icon == nil || icon?.isWave == true { self = .waves }
            else if icon?.drop != nil { self = .monthly }
            else { self = .classic }
        }
    }

    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @State private var selectedGroup: IconGroup?
    @State private var codeDraft = ""
    @State private var didCopyCode = false
    @FocusState private var isCodeFieldFocused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.xl) {
            if isGuestMode || !store.isSignedIn {
                header
                signInPrompt
            } else if let status = store.status {
                cardSection(status)
                if store.isFifty {
                    FiftyPerksView(store: store, recapStore: recapStore)
                        .id(status.code)
                } else if !status.isMember && status.joinedViaInvite == nil {
                    ClubGiftRedemption(store: store)
                        .id(status.code)
                }
                if store.pendingCode != nil { joinSection(status) }
                if store.currentDrop != nil, store.isMember { dropSection }
                if store.isMember && store.currentDrop == nil { upcomingDrop }
                inviteSection(status)
                if store.pendingCode == nil { joinSection(status) }
                if !store.isMember {
                    if store.currentDrop == nil { upcomingDrop } else { dropSection }
                }
                iconsSection
                if store.isMember {
                    accentSection
                }
                levelsSection(status)
                friendsSection(status)
                notificationsSection
            } else if store.isLoading {
                header
                ProgressView()
                    .frame(maxWidth: .infinity, minHeight: 120)
            } else {
                header
                loadFailed
            }
        }
        .task { await store.refresh(force: true) }
        .onAppear {
            store.isClubPageVisible = true
            if let pending = store.pendingCode, codeDraft.isEmpty {
                codeDraft = pending
            }
        }
        .onDisappear { store.isClubPageVisible = false }
        .gradeyClubCelebrations(isActive: true)
        .accessibilityIdentifier("gradeyClubDetail")
    }

    // MARK: Card

    private var header: some View {
        GradeyClubWordmark(size: 26)
            .foregroundStyle(Brand.primary)
            .padding(.horizontal, Spacing.xs)
            .accessibilityAddTraits(.isHeader)
    }

    private func cardSection(_ status: GradeyClubStatus) -> some View {
        VStack(alignment: .leading, spacing: Spacing.md) {
            GradeyClubCard(model: GradeyClubCardModel(store: store))
                .frame(maxWidth: 440)
                .frame(maxWidth: .infinity)

            designPicker

            if status.inviteURL != nil {
                Label {
                    Text("club.card.tap")
                } icon: {
                    GradelyIcon("qr-code-scan", size: 14)
                }
                .font(.gradely(.caption))
                .foregroundStyle(Color.gradelyLabel.opacity(0.75))
                .frame(maxWidth: .infinity)
                .accessibilityHidden(true)
            }

            progressPanel(status)
        }
    }

    @ViewBuilder private var designPicker: some View {
        let options = ClubCardDesign.allCases.filter { $0.requiredLevel <= store.level }
        ScrollViewReader { reader in
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: Spacing.sm) {
                    ForEach(options, id: \.self) { design in
                        let active = design == store.cardDesign
                        Button { store.selectCardDesign(design) } label: {
                            VStack(spacing: Spacing.xs) {
                                printPreview(design, width: 66)
                                    .overlay {
                                        if active {
                                            RoundedRectangle(cornerRadius: 9)
                                                .strokeBorder(Brand.primary, lineWidth: 2)
                                                .padding(-4)
                                        }
                                    }
                                Text(design.title)
                                    .font(.gradely(.caption).weight(.semibold))
                                    .foregroundStyle(active ? Brand.primary : Color.primary)
                            }
                            .padding(5)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(active ? .isSelected : [])
                        .accessibilityIdentifier("gradeyClubDesign-\(design.rawValue)")
                        .id(design)
                    }
                }
            }
            .defaultScrollAnchor(.center, for: .alignment)
            .onAppear { reader.scrollTo(store.cardDesign, anchor: .center) }
        }
        .accessibilityIdentifier("gradeyClubDesign")
    }

    // One segment per ten friends keeps the long final stretch readable.
    // Pending invites only extend the outline, never the filled portion.
    private func groupedProgress(_ status: GradeyClubStatus, goal: Int, tint: Color) -> some View {
        HStack(spacing: 4) {
            ForEach(0..<((goal + 9) / 10), id: \.self) { group in
                let start = group * 10
                let total = min(10, goal - start)
                let count = min(max(status.qualifiedInvites - start, 0), total)
                let pending = min(max(status.qualifiedInvites + status.pendingInvites - start, 0), total)
                GeometryReader { proxy in
                    let step = proxy.size.width / CGFloat(total)
                    ZStack(alignment: .leading) {
                        Capsule().fill(Color.gradelyTertiaryFill)
                        if pending > count {
                            Capsule().strokeBorder(tint, style: StrokeStyle(lineWidth: 1.5, dash: [4, 3]))
                                .frame(width: CGFloat(pending) * step)
                        }
                        Rectangle().fill(tint).frame(width: CGFloat(count) * step)
                    }
                    .clipShape(Capsule())
                }
                .frame(height: 8)
            }
        }
    }

    private func printPreview(_ design: ClubCardDesign, width: CGFloat) -> some View {
        ClubRewardPrint(design: design)
            .frame(width: width, height: width / 1.586)
            .clipShape(RoundedRectangle(cornerRadius: width * 0.1))
            .overlay(RoundedRectangle(cornerRadius: width * 0.1).strokeBorder(Color.primary.opacity(0.12)))
    }

    private func progressPanel(_ status: GradeyClubStatus) -> some View {
        let next = min(store.level + 1, GradeyClub.levelThresholds.count)
        let goal = GradeyClub.levelThresholds[next - 1]
        let top = store.level >= GradeyClub.levelThresholds.count
        let theme = ClubTheme.forLevel(next)
        let reward = ClubCardDesign.reward(at: next)
        let tint = Brand.primary
        let perksKey = "club.levels.\(next).perks"
        return VStack(alignment: .leading, spacing: Spacing.sm) {
            HStack(spacing: Spacing.md) {
                if let reward {
                    printPreview(reward, width: 60)
                } else {
                    ClubIconThumbnail(imageName: theme.icon.previewImageName, size: 44)
                        .accessibilityHidden(true)
                }
                VStack(alignment: .leading, spacing: 3) {
                    Text(top ? "club.progress.complete" : "club.progress.next")
                        .font(.gradely(.caption).weight(.medium))
                        .foregroundStyle(Color.gradelyLabel.opacity(0.76))
                    Text(verbatim: GradeyClub.levelName(next))
                        .font(.gradely(.title3).weight(.bold))
                }
                Spacer(minLength: 0)
                Text(verbatim: top ? "\(status.qualifiedInvites) ★" : "\(status.qualifiedInvites) / \(goal)")
                    .font(.gradely(.headline))
                    .monospacedDigit()
                    .foregroundStyle(tint)
                    .accessibilityLabel(Text(verbatim: RecapText.plural("club.levels.friends", status.qualifiedInvites)))
            }
            if goal > 20 {
                groupedProgress(status, goal: goal, tint: tint)
                    .accessibilityHidden(true)
            } else {
                HStack(spacing: goal > 12 ? 2 : 5) {
                    ForEach(0..<goal, id: \.self) { slot in
                        let counted = slot < status.qualifiedInvites
                        let waiting = !counted && slot < status.qualifiedInvites + status.pendingInvites
                        Capsule()
                            .fill(counted ? tint : Color.gradelyTertiaryFill)
                            .overlay {
                                if waiting {
                                    Capsule().strokeBorder(tint, style: StrokeStyle(lineWidth: 1.5, dash: [4, 3]))
                                }
                            }
                            .frame(height: 8)
                    }
                }
                .accessibilityHidden(true)
            }
            Text(verbatim: statusLine(status))
                .font(.gradely(.subheadline).weight(.medium))
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("gradeyClubStatusLine")
            if let date = status.nextRewardDate, !top {
                Text(verbatim: String(format: AppL10n.string("club.progress.pending"),
                                      locale: AppLanguageOverride.locale, SchoolDateFormatting.shortDate(date)))
                    .font(.gradely(.footnote))
                    .foregroundStyle(Color.gradelyLabel.opacity(0.76))
                    .fixedSize(horizontal: false, vertical: true)
            }
            if !top {
                Text(verbatim: AppL10n.string(String.LocalizationValue(perksKey)))
                    .font(.gradely(.footnote))
                    .foregroundStyle(Color.gradelyLabel.opacity(0.76))
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(Spacing.md)
        .background(tint.opacity(0.10), in: RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("gradeyClubProgress")
    }

    @ViewBuilder private var upcomingDrop: some View {
        if let next = store.drops.filter({ $0.drop.startsAt > store.serverNow })
            .min(by: { $0.drop.startsAt < $1.drop.startsAt }) {
            VStack(alignment: .leading, spacing: Spacing.md) {
                DetailSectionHeader(title: "club.drop.upcoming")
                SettingsSurface {
                    HStack(spacing: Spacing.md) {
                        ClubIconThumbnail(imageName: next.art.icon.previewImageName, size: 56)
                            .accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 4) {
                            Text(verbatim: next.art.icon.localizedTitle).font(.gradely(.headline))
                            Text(verbatim: String(format: AppL10n.string("club.drop.opens"),
                                                  locale: AppLanguageOverride.locale,
                                                  Self.dropDate(next.drop.startsAt)))
                                .font(.gradely(.subheadline))
                                .foregroundStyle(Color.gradelyLabel.opacity(0.76))
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
            }
            .accessibilityIdentifier("gradeyClubUpcomingDrop")
        }
    }

    private static func dropDate(_ date: Date) -> String {
        let formatter = DateFormatter()
        formatter.locale = AppLanguageOverride.locale
        formatter.timeZone = TimeZone(identifier: "Europe/Prague")
        formatter.setLocalizedDateFormatFromTemplate("dMMMM")
        return formatter.string(from: date)
    }

    private func statusLine(_ status: GradeyClubStatus) -> String {
        guard store.isMember else {
            if status.pendingInvites > 0 || status.joinedViaInvite?.status == .pending {
                return AppL10n.string("club.status.waiting")
            }
            return AppL10n.string("club.status.notMember")
        }
        if status.pendingInvites > 0, store.level < GradeyClub.levelThresholds.count,
           status.pendingInvites + status.qualifiedInvites >= GradeyClub.levelThresholds[store.level] {
            return AppL10n.string("club.progress.waiting")
        }
        guard let missing = GradeyClub.invitesToNextLevel(qualifiedInvites: status.qualifiedInvites, level: store.level) else {
            return AppL10n.string("club.status.top")
        }
        // "Do Party ti chybí 2 kamarádi": the level's name is declined, so
        // each level has its own sentence.
        let key = "club.status.next\(min(store.level + 1, GradeyClub.levelThresholds.count))"
        return String(
            format: AppL10n.string(String.LocalizationValue(key)),
            locale: AppLanguageOverride.locale,
            RecapText.plural("club.levels.friends", missing)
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
                    if store.isMember {
                        HStack(alignment: .center, spacing: Spacing.md) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("club.invite.codeLabel")
                                    .font(.gradely(.caption))
                                    .foregroundStyle(.secondary)
                                Text(verbatim: status.code)
                                    .font(.gradely(size: 34, weight: .bold))
                                    .kerning(3)
                                    .lineLimit(1)
                                    .minimumScaleFactor(0.56)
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
                    } else {
                        Button {
                            copy(status.code)
                        } label: {
                            GradelyLabel(LocalizedStringKey(didCopyCode ? "club.invite.copied" : "club.invite.copyCode"),
                                         systemImage: didCopyCode ? "checkmark" : "copy-01")
                                .font(.gradely(.subheadline).weight(.semibold))
                                .frame(maxWidth: .infinity)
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

                        GradeyClubStoryShareButton(model: GradeyClubCardModel(store: store), icon: store.activeIcon)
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

    // MARK: This month's icon

    @ViewBuilder
    private var dropSection: some View {
        if let current = store.currentDrop {
            let isCollected = store.isCollected(current.art)
            VStack(alignment: .leading, spacing: Spacing.md) {
                DetailSectionHeader(title: "club.drop.title")

                SettingsSurface {
                    VStack(alignment: .leading, spacing: Spacing.md) {
                        HStack(alignment: .center, spacing: Spacing.md) {
                            ClubIconThumbnail(
                                imageName: current.art.icon.previewImageName,
                                size: 64,
                                isLocked: !store.isMember
                            )
                            VStack(alignment: .leading, spacing: 2) {
                                Text(verbatim: current.art.icon.localizedTitle)
                                    .font(.gradely(.headline))
                                Text(verbatim: dropTimeLeft(current.drop))
                                    .font(.gradely(.subheadline))
                                    .foregroundStyle(.secondary)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                        }

                        if !store.isMember {
                            Text("club.drop.membersOnly")
                                .font(.gradely(.footnote))
                                .foregroundStyle(.secondary)
                                .fixedSize(horizontal: false, vertical: true)
                        } else if isCollected {
                            Button {
                                store.selectIcon(current.art.icon)
                            } label: {
                                GradelyLabel(
                                    store.activeIcon == current.art.icon ? "club.drop.inUse" : "club.drop.use",
                                    systemImage: store.activeIcon == current.art.icon ? "checkmark" : "image-01"
                                )
                                .frame(maxWidth: .infinity)
                            }
                            .buttonStyle(.bordered)
                            .tint(Brand.primary)
                            .disabled(store.activeIcon == current.art.icon)
                            .accessibilityIdentifier("gradeyClubDropUse")
                        } else {
                            Button {
                                Task { await store.claimCurrentDrop() }
                            } label: {
                                if store.isClaimingDrop {
                                    ProgressView()
                                        .frame(maxWidth: .infinity)
                                } else {
                                    GradelyLabel("club.drop.claim", systemImage: "gift")
                                        .frame(maxWidth: .infinity)
                                }
                            }
                            .buttonStyle(PrimaryButtonStyle())
                            .disabled(store.isClaimingDrop)
                            .accessibilityIdentifier("gradeyClubDropClaim")
                        }

                        if let message = store.dropErrorMessage {
                            Text(verbatim: message)
                                .font(.gradely(.caption))
                                .foregroundStyle(.red)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
            }
            .accessibilityIdentifier("gradeyClubDrop")
        }
    }

    private func dropTimeLeft(_ drop: GradeyClubDrop) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Europe/Prague") ?? .current
        let days = max(calendar.dateComponents([.day], from: calendar.startOfDay(for: store.serverNow),
                                                to: drop.endsAt.addingTimeInterval(-1)).day ?? 0, 0)
        if days < 1 {
            return AppL10n.string("club.drop.lastDay")
        }
        return RecapText.plural("club.drop.daysLeft", days)
    }

    // MARK: Icons

    private var iconsSection: some View {
        VStack(alignment: .leading, spacing: Spacing.md) {
            #if os(iOS)
            DetailSectionHeader(title: "club.icons.title")
            #else
            DetailSectionHeader(title: "club.icons.titleMac")
            #endif

            Picker("club.icons.collection", selection: Binding(
                get: { iconGroup },
                set: { selectedGroup = $0 }
            )) {
                Text("club.icons.gradients").tag(IconGroup.waves)
                Text("club.icons.classic").tag(IconGroup.classic)
                if !store.drops.isEmpty {
                    Text("club.icons.monthly").tag(IconGroup.monthly)
                }
            }
            .pickerStyle(.segmented)
            .accessibilityIdentifier("gradeyClubIconGroup")
            .onChange(of: store.activeIcon) { _, icon in selectedGroup = icon == nil ? .classic : nil }

            SettingsSurface {
                VStack(spacing: Spacing.lg) {
                    LazyVGrid(
                        columns: iconColumns,
                        alignment: .center,
                        spacing: Spacing.md
                    ) {
                        if iconGroup == .classic { iconCell(nil) }
                        ForEach(collection) { icon in
                            iconCell(icon)
                        }
                    }
                    if iconGroup == .waves {
                        SettingsRowDivider()
                        fiftyIconRow
                    }
                }
            }
        }
    }

    private var fiftyIconRow: some View {
        let active = store.activeIcon == .fifty
        return Button { store.selectIcon(.fifty) } label: {
            HStack(spacing: Spacing.md) {
                ClubIconThumbnail(imageName: ClubAppIcon.fifty.previewImageName, size: 52)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text("club.icon.fifty").font(.gradely(.headline))
                    if !store.isFifty {
                        Text(verbatim: RecapText.plural("club.levels.friends", GradeyClub.levelThresholds.last ?? 50))
                            .font(.gradely(.footnote)).foregroundStyle(.secondary)
                    }
                }
                Spacer()
                GradelyIcon(active ? "checkmark-circle-02" : store.isFifty ? "image-01" : "square-lock-02", size: 19)
                    .foregroundStyle(active ? Brand.primary : Color.secondary)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!store.isUnlocked(.fifty))
        .accessibilityAddTraits(active ? .isSelected : [])
        .accessibilityIdentifier("gradeyClubIcon-fifty")
    }

    private var iconColumns: [GridItem] {
        let cell = GridItem(.flexible(minimum: 64, maximum: 120), spacing: Spacing.md, alignment: .top)
        if dynamicTypeSize.isAccessibilitySize { return [cell, cell] }
        if iconGroup == .waves { return [cell, cell, cell] }
        return [GridItem(.adaptive(minimum: 76, maximum: 96), spacing: Spacing.md, alignment: .top)]
    }

    private var iconGroup: IconGroup {
        let group = selectedGroup ?? IconGroup(icon: store.activeIcon)
        return group == .monthly && store.drops.isEmpty ? .classic : group
    }

    private var collection: [ClubAppIcon] {
        switch iconGroup {
        case .classic:
            let base = ClubTheme.allCases.map(\.icon)
            return store.isFounding || store.isFoundingOpen ? base + [.founding] : base
        case .waves:
            return ClubAppIcon.waves
        case .monthly:
            return store.drops.map(\.art.icon)
        }
    }

    private func iconCell(_ icon: ClubAppIcon?) -> some View {
        let isUnlocked = icon.map(store.isUnlocked) ?? true
        let isSelected = isUnlocked && icon == store.activeIcon
        let state = iconState(icon)
        return Button {
            store.selectIcon(icon)
        } label: {
            VStack(spacing: Spacing.xs) {
                Group {
                    if state == .upcoming {
                        // The next drop has its own preview. The rest stay a surprise.
                        RoundedRectangle(cornerRadius: 14, style: .continuous)
                            .fill(Color.gradelyTertiaryFill)
                            .frame(width: 60, height: 60)
                            .overlay {
                                Text(verbatim: "?")
                                    .font(.gradely(size: 26, weight: .bold))
                                    .foregroundStyle(.secondary)
                            }
                    } else {
                        ClubIconThumbnail(
                            imageName: icon?.previewImageName ?? (ChristmasSeason.isActive ? "ClubIconPreviewChristmas" : "ClubIconPreviewDefault"),
                            size: 60,
                            isLocked: !isUnlocked && icon?.isWave != true
                        )
                    }
                }
                .overlay(alignment: .bottomTrailing) {
                    if state != .upcoming, !isUnlocked {
                        GradelyIcon("square-lock-02", size: 15)
                            .foregroundStyle(.white)
                            .padding(6)
                            .background(.black.opacity(0.8), in: Circle())
                            .offset(x: 4, y: 4)
                    }
                }
                .overlay {
                    RoundedRectangle(cornerRadius: 17, style: .continuous)
                        .strokeBorder(Brand.primary, lineWidth: isSelected ? 3 : 0)
                        .padding(-4)
                }
                Text(verbatim: iconTitle(icon, state: state))
                    .font(.gradely(.caption).weight(isSelected ? .semibold : .regular))
                    .foregroundStyle(isUnlocked ? Color.primary : Color.secondary)
                    .lineLimit(2)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                let note = iconNote(icon, state: state)
                if !note.isEmpty {
                    Text(verbatim: note)
                        .font(.gradely(.caption2))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
            }
            .padding(.vertical, 4)
            .frame(maxWidth: .infinity)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!isUnlocked)
        .accessibilityElement(children: .combine)
        .accessibilityValue(Text(verbatim: isSelected ? AppL10n.string("club.look.selected") : (isUnlocked ? "" : AppL10n.string("club.look.locked"))))
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .accessibilityIdentifier("gradeyClubIcon-\(icon?.rawValue ?? "default")")
    }

    private enum IconState: Equatable {
        case unlocked
        case level(Int)
        case founding
        case current
        case missed
        case upcoming
    }

    private func iconState(_ icon: ClubAppIcon?) -> IconState {
        guard let icon else { return .unlocked }
        if store.isUnlocked(icon) { return .unlocked }
        if let theme = icon.theme { return .level(theme.requiredLevel) }
        if icon == .fifty { return .level(GradeyClub.fiftyLevel) }
        if icon.isWave { return .level(1) }
        if icon == .founding { return .founding }
        if let art = icon.drop, let drop = store.drops.first(where: { $0.art == art })?.drop {
            let now = store.serverNow
            if drop.isOn(at: now) { return .current }
            return drop.endsAt <= now ? .missed : .upcoming
        }
        return .upcoming
    }

    private func iconTitle(_ icon: ClubAppIcon?, state: IconState) -> String {
        guard let icon else { return AppL10n.string("club.theme.default") }
        if case .upcoming = state { return monthName(for: icon) ?? icon.localizedTitle }
        return icon.localizedTitle
    }

    private func iconNote(_ icon: ClubAppIcon?, state: IconState) -> String {
        switch state {
        case .unlocked:
            if let icon, icon.drop != nil { return monthName(for: icon) ?? "" }
            return ""
        case .level(let level):
            return GradeyClub.levelName(level)
        case .founding:
            return AppL10n.string("club.icons.founding")
        case .current:
            return AppL10n.string("club.icons.now")
        case .missed:
            return AppL10n.string("club.icons.missed")
        case .upcoming:
            return AppL10n.string("club.icons.soon")
        }
    }

    /// "Leden" for a drop that runs in January.
    private func monthName(for icon: ClubAppIcon) -> String? {
        guard let art = icon.drop, let drop = store.drops.first(where: { $0.art == art })?.drop else { return nil }
        let formatter = DateFormatter()
        formatter.locale = AppLanguageOverride.locale
        formatter.setLocalizedDateFormatFromTemplate("LLLL")
        return formatter.string(from: drop.startsAt.addingTimeInterval(86_400)).capitalized(with: AppLanguageOverride.locale)
    }

    // MARK: Accent

    private var accentSection: some View {
        VStack(alignment: .leading, spacing: Spacing.md) {
            DetailSectionHeader(title: "club.look.accent")

            SettingsSurface {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: Spacing.md) {
                        ForEach([nil] + ClubTheme.allCases.map(Optional.some), id: \.self) { theme in
                            accentSwatch(theme)
                        }
                    }
                    .padding(.horizontal, 4)
                }
            }
        }
    }

    private func accentSwatch(_ theme: ClubTheme?) -> some View {
        let isUnlocked = theme.map(store.isUnlocked) ?? true
        let isSelected = isUnlocked && store.activeCustomTheme == nil && theme == store.activeAccent
        let colours = theme.map { [$0.primary, $0.secondary] } ?? [Brand.defaultPrimary, Brand.defaultSecondary]
        return Button {
            store.selectAccent(theme)
        } label: {
            VStack(spacing: Spacing.xs) {
                HStack(spacing: 0) {
                    ForEach(Array(colours.enumerated()), id: \.offset) { _, colour in
                        Rectangle().fill(colour)
                    }
                }
                .frame(width: 52, height: 52)
                .clipShape(Circle())
                .saturation(isUnlocked ? 1 : 0.35)
                .overlay {
                    if !isUnlocked {
                        GradelyIcon("square-lock-02", size: 14)
                            .foregroundStyle(.white)
                    }
                }
                .overlay {
                    Circle()
                        .strokeBorder(Brand.primary, lineWidth: isSelected ? 3 : 0)
                        .padding(-5)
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
        .accessibilityIdentifier("gradeyClubAccent-\(theme?.rawValue ?? "default")")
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
        }
    }

    private func levelRow(level: Int, threshold: Int, status: GradeyClubStatus) -> some View {
        let isUnlocked = store.level >= level
        let perksKey = "club.levels.\(level).perks"
        return HStack(alignment: .center, spacing: Spacing.md) {
            if let reward = ClubCardDesign.reward(at: level) {
                printPreview(reward, width: 44)
            } else {
                Text(verbatim: "\(level)")
                    .font(.gradely(.headline).weight(.bold))
                    .foregroundStyle(isUnlocked ? RecapPalette.ink : Color.secondary)
                    .frame(width: 34, height: 34)
                    .background(isUnlocked ? ClubWave.mint : Color.gradelyTertiaryFill, in: Circle())
                    .environment(\.colorScheme, .light)
            }

            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: GradeyClub.levelName(level) + " · " + RecapText.plural("club.levels.friends", threshold))
                    .font(.gradely(.body).weight(.medium))
                    .foregroundStyle(.primary)
                Text(verbatim: AppL10n.string(String.LocalizationValue(perksKey)))
                    .font(.gradely(.caption))
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            if isUnlocked {
                GradelyIcon("checkmark-circle-02", size: 18)
                    .foregroundStyle(Brand.primary)
            } else {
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

    // MARK: Notifications

    private var notificationsSection: some View {
        VStack(alignment: .leading, spacing: Spacing.md) {
            DetailSectionHeader(title: "club.notifications.title")

            SettingsSurface(padding: Spacing.md) {
                VStack(alignment: .leading, spacing: Spacing.md) {
                    Toggle(isOn: Binding(
                        get: { store.notificationSettings.friends },
                        set: { enabled in Task { await store.setNotifications(friends: enabled) } }
                    )) {
                        Text("club.notifications.friends")
                    }
                    .tint(Brand.primary)
                    .accessibilityIdentifier("gradeyClubNotifyFriends")

                    Divider()

                    Toggle(isOn: Binding(
                        get: { store.notificationSettings.drops },
                        set: { enabled in Task { await store.setNotifications(drops: enabled) } }
                    )) {
                        Text("club.notifications.drops")
                    }
                    .tint(Brand.primary)
                    .accessibilityIdentifier("gradeyClubNotifyDrops")
                }
                .disabled(store.isSavingNotifications)
            }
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
            // Gifts activate immediately. Ordinary invites always have a waiting week.
            if let joined = referral.joinedAt, joined == referral.rewardsAt {
                return AppL10n.string("club.gift.joined")
            }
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
