# Almas SDM | Project handover
15 December 2026

## Start here
Repo: https://github.com/imaanakhlaq44-debug/instalmentsoftwer
Branch: codex/almas-v19-enrollment-checks
Base: dpc-v1.9.0 at f056ee9, Android versionCode 16. Code commit: 4e33bec.
The main folder on the original PC was on an older checkout with unrelated pending work. Keep those edits separate. Check git status and git log -2 before editing.

## GitHub review copy · 18 December 2026

The local backup has code 4e33bec and notes 3de149c. GitHub code commit 920f57151a932da73f94504e08ca0f9513ecf604 has the same application changes. The existing README was left unchanged. Refer to this note for the version and current limitations.

The wizard test update is stored as a small patch to avoid copying sample identity records. The existing wizard test still expects the old labels until this patch is applied. Before running tests in a fresh clone of this branch, run these commands from the repository root:

    git apply --check docs/phone-support-test.patch
    git apply docs/phone-support-test.patch

Do not apply this patch to the original local backup, which already contains those changes. Review test fixtures before publishing and never force-push the divergent local branch. Do not share credentials or real customer data.

## Changes in 4e33bec
- Client phoneSupport, AddCustomerWizardModal and EnrollmentPage report unverified Android support and warn about blocked or unavailable setup.
- Server provisioningReadiness checks HTTPS URL structure and SHA-256 signature digest format for the readiness route and enrollment service. These checks cannot establish actual reachability or match a downloaded APK.
- android/phone-check contains the separate Android diagnostic source and an offline HTML QR reader. A read failure alone does not prove a damaged code. Do not upload live QR codes to third parties.
- No production DPC binary, release, database migration or deployment is part of this change.

## Validation and next review
Nine isolated assertions passed for phone support and provisioning settings. Full tests on this combined branch remain pending. Earlier results against the unchanged release are not evidence of this branch passing CI.
Use clean dependency installs in client and server. Use only an isolated development database. Review the test setup before running the commands below.

    cd client
    npx vitest run src/utils/phoneSupport.test.ts src/components/modals/AddCustomerWizardModal.test.tsx src/pages/EnrollmentPage.test.ts src/pages/EnrollmentPage.test.tsx
    cd ../server
    npx vitest run tests/unit/provisioningReadiness.test.ts tests/api/phone-intake.test.ts

The VPS was intentionally offline during the local checks. Normal installation is separate from factory QR provisioning. Pixel 8 QR enrollment, Device Owner status through setup, and Google authorization for financing remain unverified. Use a dedicated test handset and authorized setup only. Do not reset personal devices or start production services without approval.
