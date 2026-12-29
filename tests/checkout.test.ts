import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { extractRepoArchive } from "../src/github/checkout.ts";

/** Build one 512-byte ustar header plus padded data, by hand. */
function tarEntry(
  path: string,
  content: string,
  options: { type?: string; linkName?: string; mode?: number } = {},
): Buffer {
  const data = Buffer.from(content, "utf8");
  const header = Buffer.alloc(512);
  header.write(path, 0, 100, "utf8");
  header.write(((options.mode ?? 0o644).toString(8)).padStart(7, "0") + "\0", 100, 8, "ascii");
  header.write("0000000\0", 108, 8, "ascii");
  header.write("0000000\0", 116, 8, "ascii");
  header.write(data.length.toString(8).padStart(11, "0") + " ", 124, 12, "ascii");
  header.write("00000000000 ", 136, 12, "ascii");
  header.write("        ", 148, 8, "ascii");
  header.write(options.type ?? "0", 156, 1, "ascii");
  if (options.linkName) header.write(options.linkName, 157, 100, "utf8");
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");
  const padded = Buffer.alloc(Math.ceil(data.length / 512) * 512);
  data.copy(padded);
  return Buffer.concat([header, padded]);
}

function archive(...entries: Buffer[]): Buffer {
  return gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)]));
}

test("extracts a GitHub tarball and strips the top-level folder", () => {
  const checkout = extractRepoArchive(
    archive(
      tarEntry("owner-repo-abc123/", "", { type: "5" }),
      tarEntry("owner-repo-abc123/package.json", '{"name":"demo"}'),
      tarEntry("owner-repo-abc123/src/index.ts", "export const x = 1;\n"),
      tarEntry("owner-repo-abc123/tests/index.test.ts", "// test\n"),
    ),
  );
  try {
    assert.equal(readFileSync(join(checkout.dir, "package.json"), "utf8"), '{"name":"demo"}');
    assert.equal(
      readFileSync(join(checkout.dir, "src/index.ts"), "utf8"),
      "export const x = 1;\n",
    );
    assert.ok(existsSync(join(checkout.dir, "tests/index.test.ts")));
    assert.ok(!existsSync(join(checkout.dir, "owner-repo-abc123")));
  } finally {
    checkout.cleanup();
  }
  assert.ok(!existsSync(checkout.dir));
});

test("parent-directory traversal is refused", () => {
  assert.throws(
    () =>
      extractRepoArchive(
        archive(
          tarEntry("owner-repo-abc123/package.json", "{}"),
          tarEntry("owner-repo-abc123/../../escape.txt", "pwned"),
        ),
      ),
    /escapes the checkout/,
  );
});

test("absolute paths are refused", () => {
  assert.throws(
    () => extractRepoArchive(archive(tarEntry("/etc/cron.d/evil", "pwned"))),
    /absolute/,
  );
});

test("symlink entries are refused even when they point inside", () => {
  assert.throws(
    () =>
      extractRepoArchive(
        archive(
          tarEntry("owner-repo-abc123/package.json", "{}"),
          tarEntry("owner-repo-abc123/link", "", { type: "2", linkName: "package.json" }),
        ),
      ),
    /refusing link entry/,
  );
});

test("hardlink entries escaping the root are refused", () => {
  assert.throws(
    () =>
      extractRepoArchive(
        archive(
          tarEntry("owner-repo-abc123/package.json", "{}"),
          tarEntry("owner-repo-abc123/link", "", { type: "1", linkName: "../../etc/passwd" }),
        ),
      ),
    /refusing link entry/,
  );
});

test("archive size cap is enforced before decompression", () => {
  const big = archive(tarEntry("owner-repo-abc123/big.txt", "x".repeat(4096)));
  assert.throws(
    () =>
      extractRepoArchive(big, {
        maxArchiveBytes: 64,
        maxDecompressedBytes: 1024 * 1024,
        maxFiles: 10,
        maxExtractedBytes: 1024 * 1024,
        maxFileBytes: 1024 * 1024,
      }),
    /download size limit/,
  );
});
