# Release checklist

Use this checklist for a version tag such as v0.3.0. Do not cancel or rewrite older v0.2.x releases; they remain published as historical builds.

1. Confirm `main` is green in CI and run locally:
   ```bash
   npm run build
   npm test
   ```
2. Run benchmarks on the release commit and record actual measured values, environment, and date in `docs/BENCHMARKS.md`. Label `--simulate` output as simulated and never cite it as a measurement.
3. Update `CHANGELOG.md` with the version and date, including user-visible changes, tests, and security notes.
4. Bump `package.json` and `package-lock.json` to the release version with `npm version <version> --no-git-tag-version --allow-same-version`, then inspect the diff.
5. Update download links, asset names, and status text in `README.md`, `docs/linux.md`, and `docs/SIGNING.md`.
6. Review `SECURITY.md`, `docs/security.md`, `docs/providers.md`, and `docs/SIGNING.md` for behavior changes such as key storage, log scrubbing, onboarding, provider presets, and signing status.
7. Commit all changes and push `main`.
8. Create and push the tag:
   ```bash
   git tag v<version>
   git push origin v<version>
   ```
9. Watch the `Release desktop builds` workflow run for the tag. It builds Linux x64, macOS arm64, macOS x64, and Windows x64, runs `npm test`, signs and attests artifacts, generates and verifies `SHA256SUMS`, and publishes the GitHub Release.
10. Verify the published release assets with verification commands from `docs/SIGNING.md`:
    - `sha256sum -c SHA256SUMS`
    - `cosign verify-blob` with the workflow identity regexp and GitHub OIDC issuer
    - `gh attestation verify` against `BOT-HARI-01/opendive`
11. Check that the release notes state platform caveats accurately: Linux unsigned binary verified by checksums and signatures, macOS unsigned or ad-hoc only, Windows signed only if SignPath Foundation variables and secret are configured.
12. Check that older v0.2.x releases are unchanged.
13. Confirm onboarding, offline demo, key storage, and docs renderer changes with a manual smoke test on a test desktop and a disposable config directory. Do not modify a user's real `~/.config/opendive` during smoke tests.
