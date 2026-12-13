# Make A Deal mobile apps (Android + iOS)

The apps are the same React code as the website, packaged with Capacitor 8.
App ID: `com.stakora.app` · Name: `Make A Deal`

| Folder / file | What it is |
|---|---|
| `android/` | Android Studio project |
| `ios/` | Xcode project (Swift Package Manager, no CocoaPods) |
| `capacitor.config.json` | App ID, name, settings |
| `.env.native` | API address the app calls (`VITE_API_BASE`) and the public site URL |
| `assets/logo.png` | Source for all icons and splash screens |

## How the app signs in

The app calls the Railway API directly and sends `X-Client: stakora-app`. The server
returns the refresh token in the response body, and the app stores it in the phone's
secure storage (Android Keystore / iOS Keychain). The website still uses its HttpOnly
cookie. Google sign-in is hidden in the app.

## After changing the React code

```powershell
cd frontend
npm run build:app      # builds with .env.native and copies into android/ and ios/
```

New icons: replace `assets/logo.png` (1024x1024), then
`npx capacitor-assets generate --iconBackgroundColor '#0b0f17' --splashBackgroundColor '#0b0f17'`.

## Android (Windows is fine)

1. Install **Android Studio** (it includes the JDK and Android SDK).
2. `npm run android` (builds, then opens the project in Android Studio).
3. Test: Run on a phone (USB debugging) or an emulator.
4. Release: **Build → Generate Signed App Bundle** → create a keystore.
   **Back up the keystore and its passwords**: without them you can never update the app.
5. Upload the `.aab` in **Google Play Console** (one-time $25 developer fee).

## iPhone (needs a Mac)

1. Copy the project to a Mac with **Xcode 16+**, run `npm install` then `npm run ios`.
2. In Xcode: select your team under **Signing & Capabilities**, then run on a device.
3. Release: **Product → Archive → Distribute App → App Store Connect**
   (Apple Developer Program, $99/year).

## Store review

Both stores require crypto wallet / staking apps to be published by a licensed or
registered business (in India: FIU-IND registration), and Apple requires an
organisation account, not an individual one. Review may also question fixed-yield
staking and the team structure. Prepare a privacy policy URL, support email,
screenshots, and a demo login for reviewers.
