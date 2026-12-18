# Omega CLI Release Artifact Verification (Signatures, SBOM & Provenance)

Every standalone Omega CLI GitHub Release built by `.github/workflows/publish.yml` generates, verifies in CI (fail-closed before upload), and publishes the following supply-chain verification assets alongside `omega-cli-<version>.tar.gz`:

- **Detached Ed25519 signature** (`omega-cli-<version>.tar.gz.sig`), signed with the CI release signing key (`RELEASE_SIGNING_PRIVATE_KEY`; release signing fails closed if the secret is unset).
- **SLSA v1.0 in-toto provenance statement** (`omega-cli-<version>.tar.gz.intoto.jsonl`) and its detached signature (`omega-cli-<version>.tar.gz.intoto.jsonl.sig`), binding the exact archive SHA-256 digest to the release tag, git commit, and GitHub Actions workflow.
- **Digest-bound CycloneDX 1.5 SBOM** (`omega-cli-<version>.tar.gz.sbom.cdx.json`) and its detached signature (`omega-cli-<version>.tar.gz.sbom.cdx.json.sig`), carrying an RFC-4122 UUIDv5 `serialNumber` (`urn:uuid:...`) and the exact archive SHA-256 digest in `metadata.component.hashes`.
- **Signing public key, checksums, and release metadata** (`release-signing-public.pem`, `SHA256SUMS.txt`, and `release-metadata.json`), recording every shipped asset's SHA-256, byte size, public key digest, and verification commands.

Each release run uploads the complete verification bundle both as assets on the GitHub Release `v<version>` and as a GitHub Actions workflow artifact (`omega-cli-release-provenance-v<version>`).

## Clean-Install Verification Steps

1. Download the release archive and verification assets from the GitHub Release for a tag (for example `v1.5.0`):

```bash
VERSION=1.5.0
gh release download "v${VERSION}" \
  --repo future-agi/omega \
  --dir ./omega-release
```

2. Verify every checksum in `SHA256SUMS.txt`:

```bash
(cd ./omega-release && sha256sum -c SHA256SUMS.txt)
```

3. Verify the detached Ed25519 signatures for the CLI archive, SLSA provenance statement, and CycloneDX SBOM using standalone `openssl` (no repository checkout required):

```bash
VERSION=1.5.0

base64 -d "./omega-release/omega-cli-${VERSION}.tar.gz.sig" > /tmp/omega-cli.sig.bin
openssl pkeyutl -verify -pubin \
  -inkey ./omega-release/release-signing-public.pem \
  -rawin \
  -in "./omega-release/omega-cli-${VERSION}.tar.gz" \
  -sigfile /tmp/omega-cli.sig.bin

base64 -d "./omega-release/omega-cli-${VERSION}.tar.gz.intoto.jsonl.sig" > /tmp/omega-cli.intoto.sig.bin
openssl pkeyutl -verify -pubin \
  -inkey ./omega-release/release-signing-public.pem \
  -rawin \
  -in "./omega-release/omega-cli-${VERSION}.tar.gz.intoto.jsonl" \
  -sigfile /tmp/omega-cli.intoto.sig.bin

base64 -d "./omega-release/omega-cli-${VERSION}.tar.gz.sbom.cdx.json.sig" > /tmp/omega-cli.sbom.sig.bin
openssl pkeyutl -verify -pubin \
  -inkey ./omega-release/release-signing-public.pem \
  -rawin \
  -in "./omega-release/omega-cli-${VERSION}.tar.gz.sbom.cdx.json" \
  -sigfile /tmp/omega-cli.sbom.sig.bin
```

4. Alternatively, run the repository verifier script to check checksums, public key digest binding, CycloneDX 1.5 SBOM digest binding, SLSA v1.0 provenance subject digest, and all three detached Ed25519 signatures in one command:

```bash
VERSION=1.5.0
node scripts/release/cli-archive-provenance.mjs verify \
  --archive "./omega-release/omega-cli-${VERSION}.tar.gz" \
  --out-dir ./omega-release \
  --public-key ./omega-release/release-signing-public.pem
```

5. Extract and run the verified standalone Omega CLI archive:

```bash
VERSION=1.5.0
mkdir -p ./omega-cli-extract
tar -xzf "./omega-release/omega-cli-${VERSION}.tar.gz" -C ./omega-cli-extract
node ./omega-cli-extract/package/omega-launch.cjs --version
```

Verification fails closed if any byte of the archive, SBOM, provenance statement, detached signature, public key, or `SHA256SUMS.txt` has been modified.
