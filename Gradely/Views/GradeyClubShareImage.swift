import ImageIO
import SwiftUI
import UniformTypeIdentifiers

/// A 1080 × 1920 PNG for an Instagram story: the member card, the invite
/// code and a QR code of the invite link. No name and no school, like the
/// Recap images.
enum GradeyClubShareImage {
    static let size = CGSize(width: 360, height: 640)

    @MainActor
    static func render(_ model: GradeyClubCardModel) -> URL? {
        let renderer = ImageRenderer(content: GradeyClubStoryCanvas(model: model))
        renderer.scale = 3
        renderer.proposedSize = ProposedViewSize(size)
        guard let image = renderer.cgImage else { return nil }

        let folder = FileManager.default.temporaryDirectory
            .appending(path: "Gradey Club", directoryHint: .isDirectory)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let url = folder.appending(path: "Gradey Club.png")
        try? FileManager.default.removeItem(at: url)
        guard let destination = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil) else {
            return nil
        }
        CGImageDestinationAddImage(destination, image, nil)
        return CGImageDestinationFinalize(destination) ? url : nil
    }
}

private struct GradeyClubStoryCanvas: View {
    let model: GradeyClubCardModel

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            GradeyClubWordmark(size: 20)
                .padding(.top, 52)

            Spacer(minLength: 24)

            Text("club.story.headline")
                .font(.gradely(size: 34, weight: .bold))
                .fixedSize(horizontal: false, vertical: true)
                .padding(.bottom, 20)

            GradeyClubCard(model: model, canFlip: false)
                .overlay {
                    // The card sits on the same colour, so it gets an edge.
                    RoundedRectangle(cornerRadius: Radius.card, style: .continuous)
                        .strokeBorder(RecapPalette.ink.opacity(0.85), lineWidth: 2)
                }

            Spacer(minLength: 24)

            HStack(alignment: .center, spacing: 18) {
                VStack(alignment: .leading, spacing: 4) {
                    Text("club.story.code")
                        .font(.gradely(size: 14, weight: .semibold))
                        .opacity(0.75)
                    Text(verbatim: model.code ?? "")
                        .font(.gradely(size: 36, weight: .bold))
                        .kerning(4)
                        .lineLimit(1)
                        .minimumScaleFactor(0.6)
                    Text("club.story.how")
                        .font(.gradely(size: 13, weight: .medium))
                        .opacity(0.75)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                if let url = model.inviteURL {
                    GradeyClubQRCode(text: url.absoluteString)
                        .frame(width: 104, height: 104)
                }
            }
            .padding(.bottom, 44)
        }
        .padding(.horizontal, 28)
        .frame(width: GradeyClubShareImage.size.width, height: GradeyClubShareImage.size.height)
        .foregroundStyle(RecapPalette.ink)
        .background(storyColour)
        .environment(\.colorScheme, .light)
        .dynamicTypeSize(.large)
    }

    /// The card keeps the member's colour; the story is the next one along,
    /// so the card stands out.
    private var storyColour: Color {
        let all = ClubTheme.allCases
        let index = all.firstIndex(of: model.colour) ?? 0
        return all[(index + 1) % all.count].recapTile
    }
}

/// Shares the story image, rendered when the button is tapped.
struct GradeyClubStoryShareButton: View {
    let model: GradeyClubCardModel

    @State private var imageURL: URL?

    var body: some View {
        Group {
            if let imageURL {
                ShareLink(item: imageURL) {
                    label
                }
            } else {
                Button {
                    imageURL = GradeyClubShareImage.render(model)
                } label: {
                    label
                }
            }
        }
        .buttonStyle(.bordered)
        .tint(Brand.primary)
        .onChange(of: model) { imageURL = nil }
        .task(id: model) {
            imageURL = GradeyClubShareImage.render(model)
        }
        .accessibilityIdentifier("gradeyClubStoryButton")
    }

    private var label: some View {
        GradelyLabel("club.invite.story", systemImage: "instagram")
            .font(.gradely(.subheadline).weight(.semibold))
            .frame(maxWidth: .infinity)
    }
}
