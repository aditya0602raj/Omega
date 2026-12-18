#!/usr/bin/env node
// Generate and verify detached Ed25519 signatures, SLSA v1.0 in-toto provenance statements,
// digest-bound CycloneDX 1.5 SBOMs, release metadata, and SHA256SUMS for standalone Omega CLI archives.
//
// Zero third-party dependencies: uses Node's built-in Ed25519 (`node:crypto`) in OpenSSL-compatible
// SPKI/PKCS#8 PEM and raw base64 signature format so clean machines can verify with either this script
// or standalone `sha256sum` + `openssl pkeyutl -verify -pubin -rawin`.

import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify,
} from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

export const IN_TOTO_STATEMENT_TYPE = "https://in-toto.io/Statement/v1";
export const SLSA_PROVENANCE_V1 = "https://slsa.dev/provenance/v1";
export const CLI_PROVENANCE_BUILD_TYPE =
  "https://github.com/future-agi/omega/blob/main/.github/workflows/publish.yml@v1";
export const CYCLONEDX_SERIAL_RE =
  /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

export function sha256Buffer(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

export function sha256File(filePath) {
  return sha256Buffer(readFileSync(filePath));
}

/** Deterministic RFC-4122 UUIDv5-formatted serial number bound to content seed. */
export function contentUuid(seed) {
  const hex = createHash("sha256").update(seed).digest("hex");
  const variant = ((Number.parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return `urn:uuid:${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function loadSigningKeys({ signingKeyPath, allowEphemeralKey, env = process.env }) {
  const envKey =
    typeof env.RELEASE_SIGNING_PRIVATE_KEY === "string"
      ? env.RELEASE_SIGNING_PRIVATE_KEY.trim()
      : "";

  if (signingKeyPath !== undefined) {
    if (!existsSync(signingKeyPath)) {
      throw new Error(`Signing private key not found: ${signingKeyPath}`);
    }
    const privateKey = createPrivateKey(readFileSync(signingKeyPath, "utf8"));
    const publicKeyPem = createPublicKey(privateKey)
      .export({ type: "spki", format: "pem" })
      .toString();
    return { privateKey, publicKeyPem };
  }

  if (envKey !== "") {
    const privateKey = createPrivateKey(envKey);
    const publicKeyPem = createPublicKey(privateKey)
      .export({ type: "spki", format: "pem" })
      .toString();
    return { privateKey, publicKeyPem };
  }

  if (!allowEphemeralKey) {
    throw new Error(
      "No signing private key configured (pass --signing-key or set RELEASE_SIGNING_PRIVATE_KEY; --allow-ephemeral-key is reserved for local/test dry runs).",
    );
  }

  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
  return { privateKey, publicKeyPem };
}

export function signFile(targetPath, privateKey, sigPath) {
  const payload = readFileSync(targetPath);
  const signature = sign(null, payload, privateKey);
  writeFileSync(sigPath, `${signature.toString("base64")}\n`, "utf8");
}

export function verifyFileSignature(targetPath, publicKeyPem, sigPath) {
  if (!existsSync(sigPath)) {
    throw new Error(`Missing detached signature: ${sigPath}`);
  }
  const encoded = readFileSync(sigPath, "utf8").trim();
  if (encoded === "" || !/^[A-Za-z0-9+/=]+$/u.test(encoded)) {
    throw new Error(`Malformed base64 signature in ${sigPath}`);
  }
  const sigBytes = Buffer.from(encoded, "base64");
  if (sigBytes.length !== 64) {
    throw new Error(`Unexpected Ed25519 signature length in ${sigPath}: ${sigBytes.length}`);
  }
  const publicKey = createPublicKey(publicKeyPem);
  const payload = readFileSync(targetPath);
  if (!verify(null, payload, publicKey, sigBytes)) {
    throw new Error(`Detached signature verification failed for ${path.basename(targetPath)}`);
  }
}

export function buildCycloneDxSbom({
  archivePath,
  archiveSha256,
  version,
  repository,
  commit,
  packageName = "@future-agi/omega",
  sourceSbomPath,
  timestamp = new Date().toISOString(),
}) {
  const filename = path.basename(archivePath);
  const encodedPkg = packageName.startsWith("@") ? `%40${packageName.slice(1)}` : packageName;
  const purl = `pkg:npm/${encodedPkg}@${version}`;

  let components = [];
  if (sourceSbomPath !== undefined && existsSync(sourceSbomPath)) {
    const sourceSbom = JSON.parse(readFileSync(sourceSbomPath, "utf8"));
    if (Array.isArray(sourceSbom.components)) {
      components = sourceSbom.components;
    }
  }

  return {
    bomFormat: "CycloneDX",
    specVersion: "1.5",
    serialNumber: contentUuid(`omega-cli-sbom:${filename}:${version}:${archiveSha256}`),
    version: 1,
    metadata: {
      timestamp,
      component: {
        type: "application",
        "bom-ref": purl,
        name: filename,
        version,
        purl,
        licenses: [{ license: { id: "Apache-2.0" } }],
        hashes: [{ alg: "SHA-256", content: archiveSha256 }],
        externalReferences: [
          {
            type: "vcs",
            url: `https://github.com/${repository}.git`,
            comment: `git commit ${commit}`,
          },
        ],
      },
    },
    components,
  };
}

export function buildSlsaProvenance({
  archivePath,
  archiveSha256,
  tag,
  version,
  repository,
  commit,
  workflowRef,
  invocationId,
  timestamp = new Date().toISOString(),
}) {
  const filename = path.basename(archivePath);
  return {
    _type: IN_TOTO_STATEMENT_TYPE,
    subject: [
      {
        name: filename,
        digest: { sha256: archiveSha256 },
      },
    ],
    predicateType: SLSA_PROVENANCE_V1,
    predicate: {
      buildDefinition: {
        buildType: CLI_PROVENANCE_BUILD_TYPE,
        externalParameters: {
          repository: `https://github.com/${repository}`,
          tag,
          version,
          artifact: filename,
        },
        resolvedDependencies: [
          {
            uri: `git+https://github.com/${repository}@refs/tags/${tag}`,
            digest: { gitCommit: commit },
          },
        ],
      },
      runDetails: {
        builder: {
          id: `https://github.com/${workflowRef}`,
        },
        metadata: {
          invocationId,
          startedOn: timestamp,
          finishedOn: timestamp,
        },
      },
    },
  };
}

export function generateCliArchiveProvenance({
  archivePath,
  outDir,
  tag,
  version,
  commit,
  repository = "future-agi/omega",
  packageName = "@future-agi/omega",
  sourceSbomPath,
  extraChecksums = [],
  signingKeyPath,
  allowEphemeralKey = false,
  env = process.env,
}) {
  if (!existsSync(archivePath)) {
    throw new Error(`Release archive not found: ${archivePath}`);
  }
  mkdirSync(outDir, { recursive: true });

  const { privateKey, publicKeyPem } = loadSigningKeys({ signingKeyPath, allowEphemeralKey, env });
  const pubKeyFilename = "release-signing-public.pem";
  const pubKeyPath = path.join(outDir, pubKeyFilename);
  writeFileSync(pubKeyPath, publicKeyPem, "utf8");

  const filename = path.basename(archivePath);
  const archiveSha256 = sha256File(archivePath);
  const archiveSize = statSync(archivePath).size;

  const sbomFilename = `${filename}.sbom.cdx.json`;
  const sbomPath = path.join(outDir, sbomFilename);
  const sbomObj = buildCycloneDxSbom({
    archivePath,
    archiveSha256,
    version,
    repository,
    commit,
    packageName,
    sourceSbomPath,
  });
  writeFileSync(sbomPath, `${JSON.stringify(sbomObj, null, 2)}\n`, "utf8");

  const workflowRef =
    env.GITHUB_WORKFLOW_REF || `${repository}/.github/workflows/publish.yml@refs/heads/main`;
  const invocationId = env.GITHUB_RUN_ID || `local-${commit.slice(0, 12)}`;

  const provFilename = `${filename}.intoto.jsonl`;
  const provPath = path.join(outDir, provFilename);
  const provObj = buildSlsaProvenance({
    archivePath,
    archiveSha256,
    tag,
    version,
    repository,
    commit,
    workflowRef,
    invocationId,
  });
  writeFileSync(provPath, `${JSON.stringify(provObj)}\n`, "utf8");

  const sigFilename = `${filename}.sig`;
  const sigPath = path.join(outDir, sigFilename);
  const provSigFilename = `${provFilename}.sig`;
  const provSigPath = path.join(outDir, provSigFilename);
  const sbomSigFilename = `${sbomFilename}.sig`;
  const sbomSigPath = path.join(outDir, sbomSigFilename);

  signFile(archivePath, privateKey, sigPath);
  signFile(provPath, privateKey, provSigPath);
  signFile(sbomPath, privateKey, sbomSigPath);

  const metaFilename = "release-metadata.json";
  const metaPath = path.join(outDir, metaFilename);
  const metadata = {
    schema_version: "1.0",
    tag,
    version,
    package: packageName,
    repository,
    commit,
    public_key: pubKeyFilename,
    public_key_sha256: sha256File(pubKeyPath),
    checksums_file: "SHA256SUMS.txt",
    artifacts: [
      {
        filename,
        sha256: archiveSha256,
        size_bytes: archiveSize,
        signature: sigFilename,
        provenance: provFilename,
        provenance_signature: provSigFilename,
        sbom: sbomFilename,
        sbom_signature: sbomSigFilename,
      },
    ],
    verification: {
      command: `node scripts/release/cli-archive-provenance.mjs verify --archive ./${filename} --out-dir . --public-key ./${pubKeyFilename}`,
      checksum_command: "sha256sum -c SHA256SUMS.txt",
      openssl_command: `base64 -d ${sigFilename} > /tmp/${filename}.sig.bin && openssl pkeyutl -verify -pubin -inkey ${pubKeyFilename} -rawin -in ${filename} -sigfile /tmp/${filename}.sig.bin`,
      docs: "docs/maintainers/release-verification.md",
    },
  };
  writeFileSync(metaPath, `${JSON.stringify(metadata, null, 2)}\n`, "utf8");

  const checksumEntries = [
    [archiveSha256, filename],
    [sha256File(sigPath), sigFilename],
    [sha256File(provPath), provFilename],
    [sha256File(provSigPath), provSigFilename],
    [sha256File(sbomPath), sbomFilename],
    [sha256File(sbomSigPath), sbomSigFilename],
    [sha256File(pubKeyPath), pubKeyFilename],
    [sha256File(metaPath), metaFilename],
  ];

  const seenNames = new Set(checksumEntries.map(([, name]) => name));
  for (const extraPath of extraChecksums) {
    if (!existsSync(extraPath)) {
      throw new Error(`Extra checksum target not found: ${extraPath}`);
    }
    const extraName = path.basename(extraPath);
    if (seenNames.has(extraName)) continue;
    seenNames.add(extraName);
    checksumEntries.push([sha256File(extraPath), extraName]);
  }

  const sumsPath = path.join(outDir, "SHA256SUMS.txt");
  writeFileSync(
    sumsPath,
    `${checksumEntries.map(([digest, name]) => `${digest}  ${name}`).join("\n")}\n`,
    "utf8",
  );
  return { metaPath, sumsPath, pubKeyPath, sigPath, provPath, provSigPath, sbomPath, sbomSigPath };
}

function parseSha256Sums(sumsPath) {
  const sumsMap = new Map();
  const lines = readFileSync(sumsPath, "utf8").split(/\r?\n/u);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line === "") continue;
    const match = /^([0-9a-f]{64})\s+(.+)$/u.exec(line);
    if (match === null) {
      throw new Error(`Malformed SHA256SUMS line: ${line}`);
    }
    sumsMap.set(match[2].trim(), match[1]);
  }
  return sumsMap;
}

export function verifyCliArchiveProvenance({ archivePath, outDir, publicKeyPath }) {
  const metaPath = path.join(outDir, "release-metadata.json");
  const sumsPath = path.join(outDir, "SHA256SUMS.txt");
  if (!existsSync(metaPath)) throw new Error(`Missing release metadata file: ${metaPath}`);
  if (!existsSync(sumsPath)) throw new Error(`Missing checksums manifest: ${sumsPath}`);
  if (!existsSync(archivePath)) throw new Error(`Archive not found: ${archivePath}`);

  const meta = JSON.parse(readFileSync(metaPath, "utf8"));
  const resolvedPubPath =
    publicKeyPath ?? path.join(outDir, String(meta.public_key ?? "release-signing-public.pem"));
  if (!existsSync(resolvedPubPath))
    throw new Error(`Missing public signing key: ${resolvedPubPath}`);

  const pubKeyPem = readFileSync(resolvedPubPath, "utf8");
  const actualPubSha = sha256File(resolvedPubPath);
  if (typeof meta.public_key_sha256 !== "string" || actualPubSha !== meta.public_key_sha256) {
    throw new Error("Public key SHA-256 does not match release-metadata.json");
  }

  const sumsMap = parseSha256Sums(sumsPath);
  if (sumsMap.get(path.basename(metaPath)) !== sha256File(metaPath)) {
    throw new Error("SHA256SUMS mismatch for release-metadata.json");
  }
  if (sumsMap.get(path.basename(resolvedPubPath)) !== actualPubSha) {
    throw new Error(`SHA256SUMS mismatch for ${path.basename(resolvedPubPath)}`);
  }

  const artifacts = Array.isArray(meta.artifacts) ? meta.artifacts : [];
  const filename = path.basename(archivePath);
  const entry = artifacts.find(
    (item) => item !== null && typeof item === "object" && item.filename === filename,
  );
  if (entry === undefined) {
    throw new Error(`Archive ${filename} is not listed in release-metadata.json`);
  }

  const actualDigest = sha256File(archivePath);
  if (actualDigest !== entry.sha256) {
    throw new Error(
      `Digest mismatch for ${filename}: expected ${entry.sha256}, got ${actualDigest}`,
    );
  }
  if (sumsMap.get(filename) !== actualDigest) {
    throw new Error(`SHA256SUMS mismatch for ${filename}`);
  }

  const sbomPath = path.join(outDir, String(entry.sbom));
  if (!existsSync(sbomPath)) throw new Error(`Missing SBOM file for ${filename}: ${sbomPath}`);
  if (sumsMap.get(path.basename(sbomPath)) !== sha256File(sbomPath)) {
    throw new Error(`SHA256SUMS mismatch for SBOM ${path.basename(sbomPath)}`);
  }
  const sbom = JSON.parse(readFileSync(sbomPath, "utf8"));
  if (sbom.bomFormat !== "CycloneDX") {
    throw new Error(
      `Unexpected SBOM format in ${path.basename(sbomPath)}: ${String(sbom.bomFormat)}`,
    );
  }
  if (typeof sbom.serialNumber !== "string" || !CYCLONEDX_SERIAL_RE.test(sbom.serialNumber)) {
    throw new Error(
      `Invalid CycloneDX serialNumber in ${path.basename(sbomPath)}: ${String(sbom.serialNumber)}`,
    );
  }
  const sbomHashes = sbom.metadata?.component?.hashes;
  const sbomSha = Array.isArray(sbomHashes)
    ? sbomHashes.find((h) => h?.alg === "SHA-256")?.content
    : undefined;
  if (sbomSha !== actualDigest) {
    throw new Error(
      `SBOM digest mismatch for ${filename}: expected ${actualDigest}, got ${String(sbomSha)}`,
    );
  }

  const provPath = path.join(outDir, String(entry.provenance));
  if (!existsSync(provPath))
    throw new Error(`Missing provenance file for ${filename}: ${provPath}`);
  if (sumsMap.get(path.basename(provPath)) !== sha256File(provPath)) {
    throw new Error(`SHA256SUMS mismatch for provenance ${path.basename(provPath)}`);
  }
  const prov = JSON.parse(readFileSync(provPath, "utf8").trim());
  if (prov._type !== IN_TOTO_STATEMENT_TYPE || prov.predicateType !== SLSA_PROVENANCE_V1) {
    throw new Error(`Invalid provenance statement schema in ${path.basename(provPath)}`);
  }
  const subjects = Array.isArray(prov.subject) ? prov.subject : [];
  const hasSubject = subjects.some(
    (s) => s?.name === filename && s?.digest?.sha256 === actualDigest,
  );
  if (!hasSubject) {
    throw new Error(`Provenance subject digest mismatch for ${filename}`);
  }

  const sigPath = path.join(outDir, String(entry.signature));
  const provSigPath = path.join(outDir, String(entry.provenance_signature));
  const sbomSigPath = path.join(outDir, String(entry.sbom_signature));
  for (const signed of [sigPath, provSigPath, sbomSigPath]) {
    if (!existsSync(signed)) throw new Error(`Missing signature file: ${signed}`);
    if (sumsMap.get(path.basename(signed)) !== sha256File(signed)) {
      throw new Error(`SHA256SUMS mismatch for signature ${path.basename(signed)}`);
    }
  }

  verifyFileSignature(archivePath, pubKeyPem, sigPath);
  verifyFileSignature(provPath, pubKeyPem, provSigPath);
  verifyFileSignature(sbomPath, pubKeyPem, sbomSigPath);

  return {
    verified: true,
    filename,
    sha256: actualDigest,
    tag: meta.tag,
    version: meta.version,
  };
}

function main(argv) {
  const [command, ...rest] = argv;
  if (command !== "generate" && command !== "verify") {
    process.stderr.write("usage: cli-archive-provenance.mjs <generate|verify> [options]\n");
    return 2;
  }

  if (command === "generate") {
    const { values } = parseArgs({
      args: rest,
      options: {
        archive: { type: "string" },
        "out-dir": { type: "string" },
        tag: { type: "string" },
        version: { type: "string" },
        commit: { type: "string" },
        repository: {
          type: "string",
          default: process.env.GITHUB_REPOSITORY || "future-agi/omega",
        },
        package: { type: "string", default: "@future-agi/omega" },
        "source-sbom": { type: "string" },
        "extra-checksum": { type: "string", multiple: true, default: [] },
        "signing-key": { type: "string" },
        "allow-ephemeral-key": { type: "boolean", default: false },
      },
      strict: true,
    });
    for (const required of ["archive", "out-dir", "tag", "version", "commit"]) {
      if (!values[required]) throw new Error(`Missing required option --${required}`);
    }
    const result = generateCliArchiveProvenance({
      archivePath: values.archive,
      outDir: values["out-dir"],
      tag: values.tag,
      version: values.version,
      commit: values.commit,
      repository: values.repository,
      packageName: values.package,
      sourceSbomPath: values["source-sbom"],
      extraChecksums: values["extra-checksum"],
      signingKeyPath: values["signing-key"],
      allowEphemeralKey: values["allow-ephemeral-key"],
    });
    process.stdout.write(`generated Omega CLI release provenance bundle: ${result.metaPath}\n`);
    return 0;
  }

  const { values } = parseArgs({
    args: rest,
    options: {
      archive: { type: "string" },
      "out-dir": { type: "string" },
      "public-key": { type: "string" },
    },
    strict: true,
  });
  for (const required of ["archive", "out-dir"]) {
    if (!values[required]) throw new Error(`Missing required option --${required}`);
  }
  const verified = verifyCliArchiveProvenance({
    archivePath: values.archive,
    outDir: values["out-dir"],
    publicKeyPath: values["public-key"],
  });
  process.stdout.write(
    `verified ${verified.filename} (${verified.sha256.slice(0, 12)}...) for ${verified.tag} (${verified.version})\n`,
  );
  return 0;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`error: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
