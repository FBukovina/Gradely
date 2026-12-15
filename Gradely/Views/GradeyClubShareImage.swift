import CoreTransferable
import ImageIO
import SwiftUI
import UniformTypeIdentifiers

extension ClubWave {
    /// Resolve once for both the invitation and Recap. Never infer eligibility
    /// from a persisted icon or card belonging to a previous account.
    static func selected(level: Int, design: ClubCardDesign, icon: ClubAppIcon?) -> ClubWave {
        guard level > 0 else { return .tide }
        if level >= GradeyClub.fiftyLevel, design == .obsidian || icon == .fifty { return .fifty }
        if let icon, let wave = ClubWave(rawValue: icon.rawValue), wave != .fifty { return wave }
        return design.requiredLevel <= level ? design.wave : .tide
    }

    var title: String {
        AppL10n.string(String.LocalizationValue("club.icon.\(rawValue)"))
    }

    var swatch: some View {
        ClubPaper(wave: self).overlay { ClubWaveLines(wave: self, placement: .icon) }
    }
}

/// A snapshot of the public invitation. No school, name, or member number.
struct GradeyClubInvitation: Equatable {
    let code: String
    let url: URL
    let level: Int
    private(set) var style: ClubWave

    var availableStyles: [ClubWave] {
        guard level > 0 else { return [] }
        return ClubWave.allCases.filter { $0 != .fifty || level >= GradeyClub.fiftyLevel }
    }

    mutating func select(_ choice: ClubWave) {
        guard availableStyles.contains(choice) else { return }
        style = choice
    }

    init?(model: GradeyClubCardModel, icon: ClubAppIcon?) {
        guard let code = model.code, let url = model.inviteURL else { return nil }
        self.code = code
        self.url = url
        self.level = model.isMember ? model.level : 0
        style = ClubWave.selected(level: level, design: model.design, icon: icon)
    }
}

/// Share exactly the PNG shown in the preview, without writing the code to a
/// shared temporary filename that a later export could overwrite.
struct GradeyClubShareImage: Transferable {
    let png: Data
    static var transferRepresentation: some TransferRepresentation {
        DataRepresentation(exportedContentType: .png) { $0.png }
            .suggestedFileName("Gradey Club.png")
    }

    @MainActor static func render(_ invite: GradeyClubInvitation) -> CGImage? {
        let renderer = ImageRenderer(content: GradeyClubStoryCanvas(invite: invite))
        renderer.scale = 3
        renderer.proposedSize = ProposedViewSize(width: 360, height: 640)
        return renderer.cgImage
    }

    init?(_ image: CGImage) {
        let bytes = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(bytes, UTType.png.identifier as CFString, 1, nil) else {
            return nil
        }
        CGImageDestinationAddImage(destination, image, nil)
        guard CGImageDestinationFinalize(destination) else { return nil }
        png = bytes as Data
    }
}

private struct GradeyClubStoryCanvas: View {
    let invite: GradeyClubInvitation

    var body: some View {
        Group {
            if invite.style == .fifty {
                VStack(spacing: 0) {
                    GradeyClubWordmark(size: 21)
                    Text(verbatim: "FIFTY")
                        .font(.gradely(size: 13, weight: .bold)).kerning(4)
                        .padding(.top, 8)
                    ClubWaveLines(wave: .fifty)
                        .frame(width: 360, height: 182)
                    Text("club.story.code").font(.gradely(size: 18, weight: .medium))
                    code(size: 61).padding(.horizontal, 22)
                    qr(size: 100)
                        .padding(.top, 18)
                }
            } else {
                VStack(alignment: .leading, spacing: 0) {
                    GradeyClubWordmark(size: 22)
                    Spacer()
                    VStack(alignment: .leading, spacing: -9) {
                        Text("club.story.join")
                        Text("club.story.club").foregroundStyle(ClubWave.mint)
                    }
                    .font(.gradely(size: 64, weight: .bold))
                    .tracking(-2)
                    ClubWaveLines(wave: invite.style)
                        .frame(height: 232)
                        .opacity(0.85)
                        .padding(.horizontal, -28)
                    Spacer()
                    HStack(spacing: 16) {
                        qr(size: 84)
                        VStack(alignment: .leading, spacing: 4) {
                            Text("club.story.code").font(.gradely(size: 17, weight: .medium))
                            code(size: 42).foregroundStyle(ClubWave.mint)
                        }
                    }
                }
                .padding(.horizontal, 28)
                .padding(.vertical, 64)
            }
        }
        .frame(width: 360, height: 640)
        .foregroundStyle(ClubWave.white)
        .background(ClubPaper(wave: invite.style))
        .clipped()
        .dynamicTypeSize(.large)
        .environment(\.locale, AppLanguageOverride.locale)
    }

    private func code(size: CGFloat) -> some View {
        Text(verbatim: invite.code)
            .font(.gradely(size: size, weight: .bold))
            .lineLimit(1)
            .minimumScaleFactor(0.62)
    }

    private func qr(size: CGFloat) -> some View {
        GradeyClubQRCode(text: invite.url.absoluteString)
            .foregroundStyle(ClubWave.ink)
            .frame(width: size, height: size)
            .padding(14)
            .background(ClubWave.white, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }
}

struct GradeyClubStoryShareButton: View {
    let model: GradeyClubCardModel
    let icon: ClubAppIcon?
    @State private var showingPreview = false

    var body: some View {
        if let invite = GradeyClubInvitation(model: model, icon: icon) {
            Button { showingPreview = true } label: {
                GradelyLabel("club.invite.story", systemImage: "instagram")
                    .font(.gradely(.subheadline).weight(.semibold))
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.bordered)
            .tint(Brand.primary)
            .accessibilityIdentifier("gradeyClubStoryButton")
            .sheet(isPresented: $showingPreview) {
                ClubInvitationPreview(invite: invite)
            }
        }
    }
}

private struct ClubInvitationPreview: View {
    let invite: GradeyClubInvitation
    @Environment(\.dismiss) private var dismiss
    @State private var selection: ClubWave?
    @State private var rendered: (invite: GradeyClubInvitation, image: Image, file: GradeyClubShareImage)?
    @State private var failed = false

    private var current: GradeyClubInvitation {
        var result = invite
        if let selection { result.select(selection) }
        return result
    }

    private func swatches(_ snapshot: GradeyClubInvitation) -> some View {
        HStack(spacing: 2) {
            ForEach(snapshot.availableStyles, id: \.self) { style in
                let active = snapshot.style == style
                Button { selection = style } label: {
                    style.swatch
                        .frame(width: 32, height: 32)
                        .clipShape(Circle())
                        .overlay {
                            if active { Circle().strokeBorder(Color.primary, lineWidth: 2).padding(-4) }
                        }
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Text(verbatim: style.title))
                .accessibilityAddTraits(active ? .isSelected : [])
            }
        }
    }

    var body: some View {
        let snapshot = current
        NavigationStack {
            VStack(spacing: 16) {
                if let rendered, rendered.invite == snapshot {
                    rendered.image
                        .resizable()
                        .scaledToFit()
                        .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
                        .accessibilityLabel(Text(verbatim: "Gradey Club · " + snapshot.code + " · " + snapshot.style.title))
                } else if failed {
                    Text("club.story.failed")
                } else {
                    ProgressView()
                }
                if invite.level > 0 {
                    ViewThatFits(in: .horizontal) {
                        swatches(snapshot).fixedSize(horizontal: true, vertical: false)
                        ScrollView(.horizontal, showsIndicators: false) { swatches(snapshot) }
                            .frame(height: 48)
                    }
                }
            }
            .padding(16)
            .navigationTitle("club.invite.story")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button { dismiss() } label: { Image(systemName: "xmark") }
                        .accessibilityLabel(Text("club.story.close"))
                }
                if let rendered, rendered.invite == snapshot {
                    ToolbarItem(placement: .confirmationAction) {
                        ShareLink(item: rendered.file, preview: SharePreview("Gradey Club", image: rendered.image)) {
                            Image(systemName: "square.and.arrow.up")
                        }
                        .accessibilityLabel(Text("club.invite.story"))
                        .accessibilityIdentifier("gradeyClubSharePNG")
                    }
                }
            }
        }
        .task(id: snapshot) {
            failed = false
            guard let cg = GradeyClubShareImage.render(snapshot), let file = GradeyClubShareImage(cg) else {
                failed = true
                return
            }
            rendered = (snapshot, Image(decorative: cg, scale: 3), file)
        }
    }
}
