import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  CYCLONEDX_SERIAL_RE,
  IN_TOTO_STATEMENT_TYPE,
  SLSA_PROVENANCE_V1,
  generateCliArchiveProvenance,
  sha256File,
  verifyCliArchiveProvenance,
} from "./cli-archive-provenance.mjs";
import { REPO_ROOT } from "./coordinates.mjs";

const SCRIPT = path.join(REPO_ROOT, "scripts/release/cli-archive-provenance.mjs");

function makeFixture(t) {
  const dir = mkdtempSync(path.join(tmpdir(), "omega-cli-prov-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const archivePath = path.join(dir, "omega-cli-1.5.0.tar.gz");
  writeFileSync(archivePath, Buffer.from("synthetic-omega-cli-tarball-bytes-v1.5.0\n", "utf8"));
  const vsixPath = path.join(dir, "omega-vscode-1.5.0.vsix");
  writeFileSync(vsixPath, Buffer.from("synthetic-vsix-bytes\n", "utf8"));
  const formulaPath = path.join(dir, "omega.rb");
  writeFileSync(formulaPath, "class Omega < Formula\nend\n", "utf8");
  const bottlePath = path.join(dir, "omega-1.5.0.all.bottle.tar.gz");
  writeFileSync(bottlePath, Buffer.from("synthetic-bottle-bytes\n", "utf8"));
  const sourceSbomPath = path.join(dir, "future-agi-omega-1.5.0.tgz.cdx.json");
  writeFileSync(
    sourceSbomPath,
    JSON.stringify({
      bomFormat: "CycloneDX",
      specVersion: "1.5",
      components: [{ type: "library", name: "zod", version: "4.6.7", purl: "pkg:npm/zod@4.6.7" }],
    }),
  );
  const { privateKey } = generateKeyPairSync("ed25519");
  const keyPath = path.join(dir, "signing-key.pem");
  writeFileSync(keyPath, privateKey.export({ type: "pkcs8", format: "pem" }).toString(), {
    mode: 0o600,
  });
  return { dir, archivePath, vsixPath, formulaPath, bottlePath, sourceSbomPath, keyPath };
}

test("generates and verifies signature, SLSA provenance, digest-bound CycloneDX SBOM, metadata, and SHA256SUMS (including OpenSSL CLI compatibility)", (t) => {
  const f = makeFixture(t);
  const generated = generateCliArchiveProvenance({
    archivePath: f.archivePath,
    outDir: f.dir,
    tag: "v1.5.0",
    version: "1.5.0",
    commit: "a".repeat(40),
    repository: "future-agi/omega",
    sourceSbomPath: f.sourceSbomPath,
    extraChecksums: [f.vsixPath, f.formulaPath, f.bottlePath],
    signingKeyPath: f.keyPath,
    env: {
      GITHUB_WORKFLOW_REF: "future-agi/omega/.github/workflows/publish.yml@refs/tags/v1.5.0",
      GITHUB_RUN_ID: "987654321",
    },
  });

  const archiveSha = sha256File(f.archivePath);
  const sbom = JSON.parse(readFileSync(generated.sbomPath, "utf8"));
  assert.equal(sbom.bomFormat, "CycloneDX");
  assert.equal(sbom.specVersion, "1.5");
  assert.match(sbom.serialNumber, CYCLONEDX_SERIAL_RE);
  assert.deepEqual(sbom.metadata.component.hashes, [{ alg: "SHA-256", content: archiveSha }]);
  assert.equal(sbom.components.length, 1);
  assert.equal(sbom.components[0].name, "zod");

  const prov = JSON.parse(readFileSync(generated.provPath, "utf8").trim());
  assert.equal(prov._type, IN_TOTO_STATEMENT_TYPE);
  assert.equal(prov.predicateType, SLSA_PROVENANCE_V1);
  assert.deepEqual(prov.subject, [
    { name: "omega-cli-1.5.0.tar.gz", digest: { sha256: archiveSha } },
  ]);
  assert.equal(
    prov.predicate.buildDefinition.resolvedDependencies[0].digest.gitCommit,
    "a".repeat(40),
  );

  const meta = JSON.parse(readFileSync(generated.metaPath, "utf8"));
  assert.equal(meta.tag, "v1.5.0");
  assert.equal(meta.public_key, "release-signing-public.pem");
  assert.equal(meta.public_key_sha256, sha256File(generated.pubKeyPath));
  assert.match(meta.verification.command, /cli-archive-provenance\.mjs verify/);
  assert.match(meta.verification.openssl_command, /openssl pkeyutl -verify/);
  assert.equal(meta.verification.docs, "docs/maintainers/release-verification.md");

  const verified = verifyCliArchiveProvenance({
    archivePath: f.archivePath,
    outDir: f.dir,
    publicKeyPath: generated.pubKeyPath,
  });
  assert.equal(verified.verified, true);
  assert.equal(verified.sha256, archiveSha);

  // Clean-machine verification with sha256sum and OpenSSL CLI must succeed.
  execFileSync("sha256sum", ["-c", "SHA256SUMS.txt"], { cwd: f.dir });
  // Also confirm publish-homebrew-tap's omega.rb checksum grep still matches.
  const sumsText = readFileSync(generated.sumsPath, "utf8");
  assert.match(sumsText, /^[0-9a-f]{64}  omega\.rb$/mu);

  for (const [target, sig] of [
    [f.archivePath, generated.sigPath],
    [generated.provPath, generated.provSigPath],
    [generated.sbomPath, generated.sbomSigPath],
  ]) {
    const rawSig = path.join(f.dir, `${path.basename(sig)}.bin`);
    writeFileSync(rawSig, Buffer.from(readFileSync(sig, "utf8").trim(), "base64"));
    execFileSync("openssl", [
      "pkeyutl",
      "-verify",
      "-pubin",
      "-inkey",
      generated.pubKeyPath,
      "-rawin",
      "-in",
      target,
      "-sigfile",
      rawSig,
    ]);
  }
});

test("fails closed when no signing key is configured without --allow-ephemeral-key", (t) => {
  const f = makeFixture(t);
  assert.throws(
    () =>
      generateCliArchiveProvenance({
        archivePath: f.archivePath,
        outDir: f.dir,
        tag: "v1.5.0",
        version: "1.5.0",
        commit: "b".repeat(40),
        env: {},
      }),
    /No signing private key configured/,
  );
});

test("fails closed when archive, SBOM, provenance, signature, public key, or SHA256SUMS is tampered", (t) => {
  const scenarios = [
    "archive",
    "sbom",
    "provenance",
    "sig",
    "provSig",
    "sbomSig",
    "pubKey",
    "sums",
  ];
  for (const scenario of scenarios) {
    const f = makeFixture(t);
    const gen = generateCliArchiveProvenance({
      archivePath: f.archivePath,
      outDir: f.dir,
      tag: "v1.5.0",
      version: "1.5.0",
      commit: "c".repeat(40),
      signingKeyPath: f.keyPath,
    });

    if (scenario === "archive") {
      writeFileSync(f.archivePath, Buffer.from("tampered-archive-bytes\n", "utf8"));
    } else if (scenario === "sbom") {
      const sbom = JSON.parse(readFileSync(gen.sbomPath, "utf8"));
      sbom.metadata.component.hashes[0].content = "0".repeat(64);
      writeFileSync(gen.sbomPath, `${JSON.stringify(sbom, null, 2)}\n`);
    } else if (scenario === "provenance") {
      const prov = JSON.parse(readFileSync(gen.provPath, "utf8").trim());
      prov.subject[0].digest.sha256 = "0".repeat(64);
      writeFileSync(gen.provPath, `${JSON.stringify(prov)}\n`);
    } else if (scenario === "sig") {
      writeFileSync(gen.sigPath, `${Buffer.alloc(64, 7).toString("base64")}\n`);
    } else if (scenario === "provSig") {
      writeFileSync(gen.provSigPath, `${Buffer.alloc(64, 8).toString("base64")}\n`);
    } else if (scenario === "sbomSig") {
      writeFileSync(gen.sbomSigPath, `${Buffer.alloc(64, 9).toString("base64")}\n`);
    } else if (scenario === "pubKey") {
      const { publicKey } = generateKeyPairSync("ed25519");
      writeFileSync(gen.pubKeyPath, publicKey.export({ type: "spki", format: "pem" }).toString());
    } else if (scenario === "sums") {
      writeFileSync(gen.sumsPath, `${"0".repeat(64)}  omega-cli-1.5.0.tar.gz\n`);
    }

    assert.throws(
      () =>
        verifyCliArchiveProvenance({
          archivePath: f.archivePath,
          outDir: f.dir,
          publicKeyPath: gen.pubKeyPath,
        }),
      new RegExp(""),
      `expected tamper scenario ${scenario} to fail closed`,
    );
  }
});

test("CLI generate and verify round-trip succeeds via subprocess and rejects tampered archive", (t) => {
  const f = makeFixture(t);
  execFileSync(process.execPath, [
    SCRIPT,
    "generate",
    "--archive",
    f.archivePath,
    "--out-dir",
    f.dir,
    "--tag",
    "v1.5.0",
    "--version",
    "1.5.0",
    "--commit",
    "d".repeat(40),
    "--signing-key",
    f.keyPath,
  ]);
  const out = execFileSync(
    process.execPath,
    [
      SCRIPT,
      "verify",
      "--archive",
      f.archivePath,
      "--out-dir",
      f.dir,
      "--public-key",
      path.join(f.dir, "release-signing-public.pem"),
    ],
    { encoding: "utf8" },
  );
  assert.match(out, /verified omega-cli-1\.5\.0\.tar\.gz/);

  writeFileSync(f.archivePath, Buffer.from("corrupted-bytes\n", "utf8"));
  assert.throws(() =>
    execFileSync(
      process.execPath,
      [
        SCRIPT,
        "verify",
        "--archive",
        f.archivePath,
        "--out-dir",
        f.dir,
        "--public-key",
        path.join(f.dir, "release-signing-public.pem"),
      ],
      { stdio: "pipe" },
    ),
  );
});

test("publish.yml signs, attests, generates digest-bound SBOM and metadata, and verifies BEFORE uploading GitHub Release", () => {
  const workflow = readFileSync(path.join(REPO_ROOT, ".github/workflows/publish.yml"), "utf8");
  const jobStart = workflow.indexOf("\n  publish-github-release:");
  const jobEnd = workflow.indexOf("\n  publish-homebrew-tap:");
  assert.ok(
    jobStart > 0 && jobEnd > jobStart,
    "publish-github-release job must exist in publish.yml",
  );
  const job = workflow.slice(jobStart, jobEnd);

  const generateAt = job.indexOf("scripts/release/cli-archive-provenance.mjs generate");
  const verifyAt = job.indexOf("scripts/release/cli-archive-provenance.mjs verify");
  const sumsCheckAt = job.indexOf("sha256sum -c SHA256SUMS.txt");
  const opensslCheckAt = job.indexOf("openssl pkeyutl -verify -pubin");
  const uploadAt = job.indexOf("gh release create");

  assert.ok(
    generateAt > 0,
    "publish-github-release generates CLI archive signature, provenance, SBOM, and metadata",
  );
  assert.ok(verifyAt > generateAt, "publish-github-release verifies bundle after generating");
  assert.ok(sumsCheckAt > verifyAt, "publish-github-release checks SHA256SUMS.txt");
  assert.ok(
    opensslCheckAt > sumsCheckAt,
    "publish-github-release runs standalone OpenSSL verification",
  );
  assert.ok(
    uploadAt > opensslCheckAt,
    "verification gate must run strictly BEFORE gh release create/upload",
  );
  assert.ok(
    job.includes("RELEASE_SIGNING_PRIVATE_KEY: ${{ secrets.RELEASE_SIGNING_PRIVATE_KEY }}"),
    "signing reads RELEASE_SIGNING_PRIVATE_KEY secret",
  );
  assert.ok(
    !job.includes("--allow-ephemeral-key"),
    "publish.yml must fail closed and never use --allow-ephemeral-key",
  );
});
