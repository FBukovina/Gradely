import CoreTransferable
import ImageIO
import SwiftUI
import UniformTypeIdentifiers

enum ClubStoryStyle: Hashable {
    case gradient(ClubAppIcon)
    case obsidian

    var title: String {
        switch self {
        case .gradient(let icon): icon.localizedTitle
        case .obsidian: AppL10n.string("club.design.obsidian")
        }
    }

    var look: RecapLook {
        switch self {
        case .gradient(let icon): RecapLook.gradient(for: icon)
        case .obsidian: RecapLook(dark: true)
        }
    }

    @ViewBuilder var swatch: some View {
        switch self {
        case .gradient:
            RecapBackground(gradient: RecapPalette.cover)
                .environment(\.recapLook, look)
        case .obsidian:
            ClubObsidian(placement: .swatch)
        }
    }
}

/// A snapshot of the public invitation. No school, name, or member number.
struct GradeyClubInvitation: Equatable {
    let code: String
    let url: URL
    let level: Int
    private(set) var style: ClubStoryStyle

    var availableStyles: [ClubStoryStyle] {
        guard level > 0 else { return [] }
        var options = ClubAppIcon.gradients.map(ClubStoryStyle.gradient)
        if level >= ClubCardDesign.obsidian.requiredLevel { options.insert(.obsidian, at: 0) }
        return options
    }

    mutating func select(_ choice: ClubStoryStyle) {
        guard availableStyles.contains(choice) else { return }
        style = choice
    }

    init?(model: GradeyClubCardModel, icon: ClubAppIcon?) {
        guard let code = model.code, let url = model.inviteURL else { return nil }
        self.code = code
        self.url = url
        self.level = model.isMember ? model.level : 0
        if model.design == .obsidian, level >= ClubCardDesign.obsidian.requiredLevel {
            style = .obsidian
        } else if let icon, icon.isGradient, model.isMember {
            style = .gradient(icon)
        } else if !model.isMember {
            style = .gradient(.tide)
        } else {
            switch model.colour {
            case .midnight: style = .gradient(.aurora)
            case .violet: style = .gradient(.dusk)
            case .pink: style = .gradient(.sorbet)
            case .gold: style = .gradient(.onyx)
            }
        }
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
        let look = invite.style.look
        VStack(spacing: 0) {
            HStack {
                GradeyClubWordmark(size: 19)
                Spacer()
                if invite.level > 0 {
                    Text(verbatim: GradeyClub.levelName(invite.level).uppercased())
                        .font(.gradely(size: 13, weight: .bold))
                        .kerning(1.6)
                }
            }
            .padding(.horizontal, 28)
            .padding(.top, 76)

            Spacer()

            Text("club.story.code")
                .font(.gradely(size: 14, weight: .semibold))
                .textCase(.uppercase)
                .kerning(2)
            Text(verbatim: invite.code)
                .font(.gradely(size: 65, weight: .bold))
                .kerning(2)
                .lineLimit(1)
                .minimumScaleFactor(0.7)
                .padding(.horizontal, 16)

            GradeyClubQRCode(text: invite.url.absoluteString)
                .foregroundStyle(.black)
                .frame(width: 96, height: 96)
                .padding(16)
                .background(.white, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                .padding(.top, 18)
            Text("club.story.how")
                .font(.gradely(size: 14, weight: .medium))
                .multilineTextAlignment(.center)
                .lineSpacing(2)
                .frame(width: 270)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 16)
                .padding(.bottom, 92)
        }
        .frame(width: 360, height: 640)
        .foregroundStyle(look.ink)
        .background {
            if invite.style == .obsidian {
                ClubObsidian(placement: .story)
            } else {
                RecapBackground(gradient: RecapPalette.cover)
                    .environment(\.recapLook, look)
                    .overlay(alignment: .top) {
                        StoryRibbon(ink: look.ink)
                            .frame(height: 165)
                            .padding(.top, 111)
                    }
            }
        }
        .clipped()
        .environment(\.colorScheme, .light)
        .dynamicTypeSize(.large)
    }
}

/// A single continuous sweep between the wordmark and the code.
private struct StoryRibbon: View {
    let ink: Color

    var body: some View {
        Canvas { context, size in
            let w = size.width, h = size.height
            let shading = GraphicsContext.Shading.linearGradient(
                Gradient(colors: [ink.opacity(0.13), ink.opacity(0.65), ink.opacity(0.13)]),
                startPoint: .zero, endPoint: CGPoint(x: w, y: h)
            )
            for i in 0..<38 {
                let t = CGFloat(i) / 37
                var path = Path()
                path.move(to: CGPoint(x: -2, y: h * (0.32 + t * 0.57)))
                path.addCurve(to: CGPoint(x: w + 2, y: h * (0.08 + t * 0.66)),
                              control1: CGPoint(x: w * 0.54, y: h * (1.51 - t * 1.94)),
                              control2: CGPoint(x: w * 0.46, y: h * (-0.55 + t * 2.08)))
                context.stroke(path, with: shading, lineWidth: 0.72)
            }
        }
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
    @State private var selection: ClubStoryStyle?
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
