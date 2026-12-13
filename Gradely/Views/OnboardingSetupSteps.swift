import AuthenticationServices
import SwiftUI

// MARK: - Gradey ID

/// First-run and returning-user Gradey ID sign-in. This is the only full-screen
/// account setup surface; settings never hosts that flow.
struct OnboardingAccountStep: View {
    @State private var viewModel: GradeyIDViewModel
    @State private var offersPasskey = false
    @State private var isSigningInWithPasskey = false
    @State private var passkeyErrorMessage: String?
    private let accountIntent: OnboardingAccountIntent
    private let passkeySignIn: (() async throws -> Void)?
    private let onContinueWithoutAccount: (() -> Void)?
    private let onSignedIn: () -> Void

    init(
        journey _: OnboardingJourney,
        accountIntent: OnboardingAccountIntent = .getStarted,
        authClient: any GradeyAuthClient,
        passkeySignIn: (() async throws -> Void)? = nil,
        onContinueWithoutAccount: (() -> Void)? = nil,
        onSignedIn: @escaping () -> Void
    ) {
        _viewModel = State(initialValue: GradeyIDViewModel(authClient: authClient))
        self.accountIntent = accountIntent
        self.passkeySignIn = passkeySignIn
        self.onContinueWithoutAccount = onContinueWithoutAccount
        self.onSignedIn = onSignedIn
    }

    var body: some View {
        OnboardingStepScaffold(
            title: accountIntent == .logIn
                ? "onboarding.account.login.title"
                : "onboarding.account.title",
            message: accountIntent == .logIn
                ? "onboarding.account.login.body"
                : "onboarding.account.body"
        ) {
            GradelyAppleSignInButton(
                isLoading: viewModel.isLoading,
                onCompletion: handleAppleResult,
                onMockSignIn: signInForUITesting
            )

            if let passkeySignIn, offersPasskey {
                Button {
                    signIn(with: passkeySignIn)
                } label: {
                    HStack(spacing: Spacing.sm) {
                        if isSigningInWithPasskey {
                            ProgressView()
                                .controlSize(.small)
                        } else {
                            GradelyIcon("key-01", size: 18)
                        }
                        Text("onboarding.account.passkey")
                            .font(.gradely(.body).weight(.semibold))
                    }
                    .foregroundStyle(.primary)
                    .frame(maxWidth: .infinity)
                    .frame(height: ControlMetrics.prominentButtonHeight)
                    .overlay(
                        RoundedRectangle(cornerRadius: Radius.sm, style: .continuous)
                            .strokeBorder(Color.primary.opacity(0.22), lineWidth: 1)
                    )
                    .contentShape(RoundedRectangle(cornerRadius: Radius.sm, style: .continuous))
                }
                .buttonStyle(.plain)
                .disabled(viewModel.isLoading || isSigningInWithPasskey)
                .accessibilityIdentifier("gradeyIDPasskeyButton")
            }

            if viewModel.isLoading {
                HStack(spacing: Spacing.sm) {
                    ProgressView()
                        .controlSize(.small)
                    Text("gradey.auth.signingIn")
                        .font(.gradely(.footnote))
                        .foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity)
                .accessibilityIdentifier("gradeyIDSigningIn")
            }

            if let onContinueWithoutAccount {
                Button(action: onContinueWithoutAccount) {
                    PlainLinkLabel("onboarding.upgrade.account.continueWithout")
                }
                .buttonStyle(.plain)
                .disabled(viewModel.isLoading)
                .accessibilityIdentifier("gradeyIDBypassButton")
            }
        }
        .alert("gradey.auth.title", isPresented: errorBinding) {
            Button("action.ok", role: .cancel) { viewModel.clearError() }
        } message: {
            Text(viewModel.errorMessage ?? "")
        }
        .alert(
            "gradey.auth.title",
            isPresented: Binding(
                get: { passkeyErrorMessage != nil },
                set: { if !$0 { passkeyErrorMessage = nil } }
            )
        ) {
            Button("action.ok", role: .cancel) { passkeyErrorMessage = nil }
        } message: {
            Text(passkeyErrorMessage ?? "")
        }
        .task {
            offersPasskey = await PasskeySignInAvailability.showsOnWelcome()
        }
        .accessibilityIdentifier("onboardingStep-account")
    }

    private func signIn(with passkeySignIn: @escaping () async throws -> Void) {
        guard !isSigningInWithPasskey else { return }
        isSigningInWithPasskey = true
        Task {
            defer { isSigningInWithPasskey = false }
            do {
                try await passkeySignIn()
            } catch SchoolPasskeyError.cancelled {
                // The person closed the Face ID / Touch ID sheet.
            } catch {
                passkeyErrorMessage = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
            }
        }
    }

    private func signInForUITesting() {
        Task {
            if await viewModel.signInWithApple(identityToken: "ui-test", nonce: "ui-test", fullName: nil) {
                onSignedIn()
            }
        }
    }

    private func handleAppleResult(_ result: Result<ASAuthorization, Error>, nonce: AppleSignInNonce?) {
        switch result {
        case .success(let authorization):
            guard let nonce,
                  let credential = authorization.credential as? ASAuthorizationAppleIDCredential,
                  let tokenData = credential.identityToken,
                  let token = String(data: tokenData, encoding: .utf8)
            else {
                viewModel.errorMessage = GradeyAuthError.missingIdentityToken.errorDescription
                return
            }

            let fullName = [credential.fullName?.givenName, credential.fullName?.familyName]
                .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
                .filter { !$0.isEmpty }
                .joined(separator: " ")

            Task {
                if await viewModel.signInWithApple(
                    identityToken: token,
                    nonce: nonce.rawValue,
                    fullName: fullName.isEmpty ? nil : fullName
                ) {
                    onSignedIn()
                }
            }
        case .failure(let error):
            viewModel.errorMessage = error.localizedDescription
        }
    }

    private var errorBinding: Binding<Bool> {
        Binding(
            get: { viewModel.errorMessage != nil },
            set: { if !$0 { viewModel.clearError() } }
        )
    }
}

// MARK: - Shared onboarding language

struct OnboardingStepScaffold<Content: View>: View {
    let title: LocalizedStringKey
    let message: LocalizedStringKey
    let titleSize: CGFloat
    let contentSpacing: CGFloat
    let verticalPadding: CGFloat
    @ViewBuilder let content: Content

    init(
        title: LocalizedStringKey,
        message: LocalizedStringKey,
        titleSize: CGFloat = 38,
        contentSpacing: CGFloat = Spacing.xl,
        verticalPadding: CGFloat = Spacing.xxl,
        @ViewBuilder content: () -> Content
    ) {
        self.title = title
        self.message = message
        self.titleSize = titleSize
        self.contentSpacing = contentSpacing
        self.verticalPadding = verticalPadding
        self.content = content()
    }

    var body: some View {
        ZStack {
            SettingsBackground()

            ScrollView {
                VStack(alignment: .leading, spacing: contentSpacing) {
                    OnboardingStepHero(title: title, message: message, titleSize: titleSize)
                    content
                }
                .padding(.horizontal, 20)
                .padding(.vertical, verticalPadding)
                .frame(maxWidth: 560)
                .frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
        }
    }
}

struct OnboardingStepHero: View {
    let title: LocalizedStringKey
    let message: LocalizedStringKey
    var titleSize: CGFloat = 38

    var body: some View {
        SettingsModalFlowHero(
            title: title,
            message: message,
            titleSize: min(titleSize, 36)
        )
    }
}
