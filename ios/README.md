# ALMAS SDM shop app for iPhone

The iPhone version of the shop app (`android/shop`). Same bundle name, `pk.almassdm.shop`, the same
dashboard at `https://app.almassdm.pro`, and the same native pieces:

| Piece | Android | iPhone (this folder) |
|---|---|---|
| Splash and welcome screen | native | native (UIKit) |
| CNIC scan on the sale form | ML Kit + CameraX | Apple Vision + document camera, offline; `CnicCardReader.swift` is a line-by-line port and runs the same test cases |
| Print / save page | PrintManager | `UIPrintInteractionController` |
| Downloads (PDF / CSV) | Save dialog | Share sheet (Save to Files, WhatsApp …) |
| Copy CNIC / phone | clipboard, marked sensitive | clipboard, this phone only, cleared after 10 minutes |
| Offline screen, app menu, payment page bar | native | native |
| Lock packs for sale in the app | hidden in the Play build | hidden (`(AppStore)` in the user agent; see `client/src/utils/nativeApp.ts`) |

`native_bridge.js` and `cnic_shim.js` are shared with Android unchanged. `Shop/Resources/ios_shim.js`
gives them the `AlmasDocument` / `AlmasCnic` objects that Android's WebMessageListener provides.

There is no `.xcodeproj` in git: `project.yml` is an [XcodeGen](https://github.com/yonaskolb/XcodeGen) spec and
the project is generated on the Mac runner. No Mac is needed to ship: GitHub Actions builds, tests, signs and
uploads (`.github/workflows/build-ios-shop.yml`).

## What is proven and what is not

- The CNIC reader and navigation rules have unit tests (`ShopTests/`), run on an iPhone simulator on every PR.
- **Nobody has run this app on a real iPhone yet.** TestFlight is the first place it runs on hardware: check
  sign-in, a sale with CNIC scan, a payment, a PDF download and printing before sending it for review.

## Pehli dafa: App Store par bhejne ke qadam (owner)

1. **App Store Connect → Users and Access → Integrations → App Store Connect API → Team Keys → "+"**.
   Naam: `GitHub upload`, Access: **Admin** (Admin is liye ke Xcode khud certificate aur profile bana sake).
   Generate → `.p8` file **sirf ek dafa** download hoti hai, sambhal kar rakhein. Key ID aur upar likha Issuer ID note karein.
2. **Team ID**: developer.apple.com → Account → Membership details → Team ID.
3. **GitHub → repo → Settings → Secrets and variables → Actions → New repository secret** — chaar secrets:
   - `APPLE_TEAM_ID` — Team ID
   - `ASC_KEY_ID` — Key ID
   - `ASC_ISSUER_ID` — Issuer ID
   - `ASC_KEY_P8_BASE64` — `.p8` file base64 mein. Windows PowerShell mein:
     `[Convert]::ToBase64String([IO.File]::ReadAllBytes("C:\path\AuthKey_XXXX.p8")) | Set-Clipboard`
     phir paste karein.
4. **App Store Connect → Apps → "+" → New App**: Platform iOS, Name `ALMAS SDM – Shop Manager`,
   Primary language English, Bundle ID `pk.almassdm.shop` (agar list mein na ho to pehle
   developer.apple.com → Identifiers → "+" → App IDs → `pk.almassdm.shop`), SKU `almassdm-shop-ios`,
   User access: Full access.
5. **GitHub → Actions → "Build iOS shop app" → Run workflow** (upload ticked). 10–30 minute baad build
   TestFlight mein aa jata hai.
6. TestFlight mein apne iPhone par install karke upar wali checks karein.
7. App page par: screenshots (6.9" iPhone, kam az kam 3), description, keywords, support URL
   `https://almassdm.pro`, privacy URL `https://app.almassdm.pro/privacy`, App Privacy (data types:
   name, phone, CNIC as "other user content", photos — linked to user, not tracking), age rating, price Free.
8. **App Review Information**: ek demo shop account (email + password) jis mein kuch customers hon, aur note:
   *"Business app for mobile phone shops in Pakistan that sell phones on installments. Sign in with the demo
   account. Lock licences are bought on our website by the shop owner; the app does not sell them."*
9. Build select karke **Add for Review → Submit**.

## Releasing an update

Bump `MARKETING_VERSION` in `project.yml` for a new visible version (1.0.1, 1.1.0 …). The build number is the
workflow run number, so every upload is unique without editing anything.
