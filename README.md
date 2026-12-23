# Gradely

Gradely is a SwiftUI app for checking school data from Bakaláři. It gives students a cleaner, faster view of subjects, weighted averages, recent marks, absences, timetables, and what-if grade calculations.

Gradely will be available on the App Store. Source code lives at [FBukovina/Gradely](https://github.com/FBukovina/Gradely).

**[NO-CLAUDE](LICENSE)** · All rights reserved. The license prohibits use of Gradey’s original material by Anthropic or through any of its models or services, including Claude Code.

## Features

- Sign in with a Bakaláři URL.
- Store sessions securely in Keychain and renew expired Bakaláři tokens.
- Cache marks locally so the dashboard can show recent data while refreshing.
- View overall average, total marks, best subject, and subjects that need attention.
- Hide and restore absence lessons or whole days locally. Gradey adjusts its statistics, keeps edits on this device, and asks for review if the school's record changes; school records are never edited.
- Open a subject detail page with individual marks, weights, dates, absence data, and point-based marks.
- Try a theoretical mark and weight to preview the new subject average.
- Run the app against a built-in mock Bakaláři client, no real school account required.

## Requirements

- macOS with Xcode installed.
- The project is currently configured with an iOS 26.5 deployment target.
- A Bakaláři school account for live use.

## Getting Started

1. Clone the repository.
2. Open `Gradely.xcodeproj` in Xcode.
3. Select the `Gradely` scheme.
4. Choose an iPhone simulator or a connected device.
5. Build and run.

For command-line builds, first check available simulator destinations:

```sh
xcodebuild -project Gradely.xcodeproj -scheme Gradely -showdestinations
```

Then build with one of the listed destinations:

```sh
xcodebuild -project Gradely.xcodeproj -scheme Gradely -destination 'platform=iOS Simulator,name=iPhone 17' build
```

## School URL Setup

Use the same school address where you normally sign in.

1. Open your school's Bakalari login page in a browser.
2. Copy the school's main address, not the full redirected page after sign-in.
3. Paste it into the **School URL** field in Gradely.
4. If the copied link ends with `/login` or `/next/login`, remove that part.

Example:

```text
https://demo.bakalari.cz
```

Gradely also accepts the address without `https://`, for example `demo.bakalari.cz`, and adds the secure HTTPS part automatically.

## Nastavení URL školy

Použijte stejnou webovou adresu Bakaláři, na které se běžně přihlašujete ke školnímu účtu.

1. Otevřete v prohlížeči přihlašovací stránku Bakaláři vaší školy.
2. Zkopírujte hlavní adresu školy, ne celé přesměrování po přihlášení.
3. Vložte ji v Gradely do pole **URL školy**.
4. Pokud zkopírovaný odkaz končí `/login` nebo `/next/login`, tuto část smažte.

Příklad:

```text
https://demo.bakalari.cz
```

Gradely přijme i adresu bez `https://`, například `demo.bakalari.cz`, a zabezpečenou část HTTPS doplní automaticky.

## Project Structure

```text
Gradely/
  Services/       School data repository and Bakaláři client
  Stores/         Keychain-backed session storage and local marks cache
  ViewModels/     Observable state for login, dashboard, and subject detail
  Views/          SwiftUI screens and reusable UI components
  Support/        App environment, date formatting, grade math, URL normalization
  Resources/      Localized strings
```

## Demo data

The app supports mock launch arguments for running without a school account:

- `-uiTestingMockAPI` uses local preview data instead of live network calls.
- `-uiTestingLoggedIn` starts with a saved mock session.
- `-uiTestingCachedMarks` starts with cached mock marks.

## Privacy

Gradey keeps Bakaláři credentials and the device's session in Keychain and uses the password only for direct HTTPS sign-in to the school. Linking or reconnecting creates a separate school token family on the device for background mark checks; only those tokens are uploaded to Gradey. A new device signs in to the school again. Cached marks are written to the app's Application Support directory. The app requires HTTPS school URLs.

This describes the source in this checkout. The production rollout, existing encrypted-password cleanup, and policy publication are tracked in [Bakaláři password removal](Docs/BakalariPasswordPrivacy.md). Gradey for Web's QR pairing architecture, security model, and deployment guide are documented in [Gradey for Web](Docs/GradeyForWeb.md).

Gradely is not an official Bakaláři product.
