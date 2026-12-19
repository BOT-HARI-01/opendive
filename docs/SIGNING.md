# Signing and release verification

Opendive releases use free and open-source verification only. There are no paid account requirements for Linux checksums, keyless Sigstore signing, or GitHub build provenance. Windows Authenticode signing through the SignPath Foundation is optional and activates only when the repository owner configures it. macOS notarization is not enabled because it requires a paid Apple Developer account.

## What ships with a tag release

For a `v*` tag, `.github/workflows/release.yml` builds Linux x64, macOS arm64, macOS x64, and Windows x64 packages, then publishes a GitHub Release with:

- platform artifacts built by electron-builder (AppImage, tar.gz, dmg, zip, NSIS exe, update metadata, and blockmaps),
- `SHA256SUMS`, generated from the final asset set by `scripts/release-checksums.mjs`,
- a per-artifact keyless Sigstore bundle `*.sigstore.json` for packaged artifacts and update metadata,
- `SHA256SUMS.sigstore.json`, a keyless Sigstore bundle for the checksum manifest,
- GitHub build provenance attestations for every platform and for `SHA256SUMS`, attached as `opendive-<platform>.attestation.json` and `SHA256SUMS.attestation.json`.

Older `v0.2.x` releases remain published for history and are superseded by v0.4.0. They do not have the full checksum, Sigstore, and attestation asset set described here.

## 1. Verify checksums

Download the release assets into one directory, including `SHA256SUMS`, then run:

```bash
sha256sum -c SHA256SUMS
```

On macOS, `shasum -a 256 -c SHA256SUMS` works if GNU `sha256sum` is not installed. On Windows PowerShell, compare `Get-FileHash -Algorithm SHA256 <file>` output against the matching line in `SHA256SUMS`.

`SHA256SUMS` intentionally excludes itself, `*.sigstore.json`, and `*.attestation.json` so the manifest stays stable when signatures and attestations are attached.

To verify a local release folder during development:

```bash
node scripts/release-checksums.mjs generate release
node scripts/release-checksums.mjs verify release
```

## 2. Verify keyless Sigstore signatures with cosign

Install [cosign](https://docs.sigstore.dev/cosign/system_config/installation/) (for example from its GitHub Releases page), then verify an artifact against its `.sigstore.json` bundle:

```bash
cosign verify-blob \
  --bundle Opendive-Linux-0.4.0-x86_64.AppImage.sigstore.json \
  --certificate-identity-regexp 'https://github.com/BOT-HARI-01/opendive/.github/workflows/release.yml@refs/tags/.*' \
  --certificate-oidc-issuer 'https://token.actions.githubusercontent.com' \
  Opendive-Linux-0.4.0-x86_64.AppImage
```

Verify the checksum manifest the same way:

```bash
cosign verify-blob \
  --bundle SHA256SUMS.sigstore.json \
  --certificate-identity-regexp 'https://github.com/BOT-HARI-01/opendive/.github/workflows/release.yml@refs/tags/.*' \
  --certificate-oidc-issuer 'https://token.actions.githubusercontent.com' \
  SHA256SUMS
```

Signing uses the GitHub Actions OIDC identity of the release workflow, not a long-lived private key and not a paid certificate. Each bundle records the workflow identity, commit, and transparency log entry. The identity regexp above pins verification to this repository's release workflow on a tag; tighten it to a single tag when you want stricter verification, for example `https://github.com/BOT-HARI-01/opendive/.github/workflows/release.yml@refs/tags/v0.4.0`.

## 3. Verify GitHub build provenance attestations

With the GitHub CLI installed and authenticated:

```bash
gh attestation verify Opendive-Linux-0.4.0-x86_64.AppImage --repo BOT-HARI-01/opendive
gh attestation verify SHA256SUMS --repo BOT-HARI-01/opendive
```

The release also attaches the bundle files (`opendive-linux-x64.attestation.json`, `opendive-mac-arm64.attestation.json`, `opendive-mac-x64.attestation.json`, `opendive-win-x64.attestation.json`, and `SHA256SUMS.attestation.json`). To verify from a specific bundle file without querying the attestation API:

```bash
gh attestation verify Opendive-Linux-0.4.0-x86_64.AppImage \
  --repo BOT-HARI-01/opendive \
  --bundle opendive-linux-x64.attestation.json
```

The platform attestation bundle covers the artifacts built in that platform job, while Sigstore bundles are attached per artifact as `*.sigstore.json`. Provenance records that GitHub Actions built the artifact in this repository from a specific commit and workflow; it does not prove the source code is bug-free.

## Platform signing status

### Linux

Linux AppImage and tar.gz binaries are not code-signed. Verify them with `SHA256SUMS`, keyless Sigstore bundles, and GitHub build provenance. The release workflow runs on `ubuntu-24.04` and requires no paid signing service.

### macOS

macOS builds are unsigned or ad-hoc signed only. They are not signed with an Apple Developer ID and not notarized, because Apple Developer membership and notarization credentials require a paid account. Gatekeeper will warn on first launch. After verifying checksums and signatures, you can remove the quarantine attribute from the downloaded app or open it from Finder with right-click > Open:

```bash
xattr -dr com.apple.quarantine /Applications/Opendive.app
```

macOS builds remain experimental and are not the validated v0.4.0 target. Use them only after independent review or with test accounts.

### Windows

Windows NSIS installers are signed through the [SignPath Foundation](https://signpath.org/foundation) when the repository has the required free open-source signing setup. SignPath Foundation provides free code signing for eligible open-source projects; eligibility and approval are handled by SignPath, not by this repository. If the repository variables and secret below are absent, the Windows installer remains unsigned and the workflow logs that it skipped SignPath.

To enable optional SignPath signing, apply to the SignPath Foundation and add these repository settings:

Variables (Settings > Secrets and variables > Actions > Variables):

- `SIGNPATH_ORGANIZATION_ID`
- `SIGNPATH_PROJECT_SLUG`
- `SIGNPATH_SIGNING_POLICY_SLUG`
- `SIGNPATH_ARTIFACT_CONFIG_SLUG` (optional, defaults to `github-action`)

Secret (Settings > Secrets and variables > Actions > Secrets):

- `SIGNPATH_API_TOKEN`

When configured, the `win-x64` build job uploads the unsigned installer as a temporary workflow artifact, submits a signing request through `signpath/github-action-submit-signing-request`, waits for completion, and replaces the installer under `release/` with the signed file before checksums, Sigstore signing, attestation, and publishing. No fake token or placeholder secret is committed. Without configuration, Windows builds stay unsigned and can still be verified with checksums, Sigstore, and provenance.

## Secrets and false claims

- Do not add signing tokens, API keys, or certificates to the repository or workflow files.
- Release notes and docs must not claim macOS or Windows binaries are signed when the corresponding signing step did not run.
- `SIGNPATH_*` values are read from repository variables and secrets only.
- Keyless cosign and GitHub artifact attestations use short-lived GitHub OIDC credentials and require no paid service.

## Release notes verification block

Each tag release page includes a short verification block with `sha256sum -c`, `cosign verify-blob`, and `gh attestation verify` commands adjusted for that tag. See [docs/RELEASE_CHECKLIST.md](./RELEASE_CHECKLIST.md) for the full release procedure.
