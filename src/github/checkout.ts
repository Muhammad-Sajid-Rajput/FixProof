import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix, sep } from "node:path";
import { gunzipSync } from "node:zlib";

/**
 * Safe extraction of a GitHub repository tarball.
 *
 * The archive is untrusted input: it comes from a repository the app
 * was installed on, which is not the same as code we trust. Rules
 * enforced here, before anything is written:
 * - Archive, decompressed size, file count, and extracted size caps.
 * - No absolute paths, drive paths, or parent-directory escapes.
 * - No link entries at all. A symlink or hardlink that points inside
 *   today can be combined with a later entry to write outside, so
 *   links are refused rather than resolved.
 * - Only regular files and directories. Devices and FIFOs refused.
 * - The single top-level folder GitHub wraps tarballs in is stripped.
 *
 * Extraction uses a small tar parser written here plus node zlib.
 * No new runtime dependency, and no shelling out to system tar,
 * whose path handling varies by platform.
 */

export interface CheckoutLimits {
  maxArchiveBytes: number;
  maxDecompressedBytes: number;
  maxFiles: number;
  maxExtractedBytes: number;
  maxFileBytes: number;
}

export const DEFAULT_CHECKOUT_LIMITS: CheckoutLimits = {
  maxArchiveBytes: 50 * 1024 * 1024,
  maxDecompressedBytes: 256 * 1024 * 1024,
  maxFiles: 10_000,
  maxExtractedBytes: 256 * 1024 * 1024,
  maxFileBytes: 64 * 1024 * 1024,
};

export interface Checkout {
  dir: string;
  cleanup(): void;
}

interface TarEntry {
  path: string;
  type: string;
  mode: number;
  data: Buffer;
}

function readString(buffer: Buffer, start: number, length: number): string {
  const slice = buffer.subarray(start, start + length);
  const end = slice.indexOf(0);
  return slice.subarray(0, end === -1 ? length : end).toString("utf8");
}

function readOctal(buffer: Buffer, start: number, length: number, field: string): number {
  const raw = readString(buffer, start, length).trim();
  if (raw === "") return 0;
  if (!/^[0-7]+$/.test(raw)) {
    throw new Error(`invalid tar ${field} field`);
  }
  return Number.parseInt(raw, 8);
}

function verifyChecksum(header: Buffer): void {
  const stored = readOctal(header, 148, 8, "checksum");
  let sum = 0;
  for (let i = 0; i < 512; i++) {
    sum += i >= 148 && i < 156 ? 0x20 : header[i];
  }
  if (sum !== stored) throw new Error("tar header checksum mismatch");
}

/** Parse pax extended header records ("<len> <key>=<value>\n", byte-length prefixed). */
function parsePax(data: Buffer): Record<string, string> {
  const records: Record<string, string> = {};
  let offset = 0;
  while (offset < data.length) {
    const space = data.indexOf(0x20, offset);
    if (space === -1) break;
    const length = Number.parseInt(data.subarray(offset, space).toString("ascii"), 10);
    if (!Number.isFinite(length) || length <= 0 || offset + length > data.length) break;
    const record = data.subarray(space + 1, offset + length).toString("utf8").trimEnd();
    const equals = record.indexOf("=");
    if (equals > 0) records[record.slice(0, equals)] = record.slice(equals + 1);
    offset += length;
  }
  return records;
}

function parseTar(buffer: Buffer, limits: CheckoutLimits): TarEntry[] {
  const entries: TarEntry[] = [];
  let offset = 0;
  let pendingPath: string | undefined;
  let pendingLinkPath: string | undefined;
  let totalBytes = 0;

  while (offset + 512 <= buffer.length) {
    const header = buffer.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    verifyChecksum(header);
    const size = readOctal(header, 124, 12, "size");
    const mode = readOctal(header, 100, 8, "mode");
    const type = String.fromCharCode(header[156] || 0x30);
    const name = readString(header, 0, 100);
    const prefix = readString(header, 345, 155);
    const linkName = readString(header, 157, 100);
    const dataStart = offset + 512;
    const dataEnd = dataStart + size;
    if (dataEnd > buffer.length) throw new Error("truncated tar archive");
    const data = buffer.subarray(dataStart, dataEnd);
    offset = dataStart + Math.ceil(size / 512) * 512;

    if (type === "x") {
      const pax = parsePax(data);
      if (pax.path) pendingPath = pax.path;
      if (pax.linkpath) pendingLinkPath = pax.linkpath;
      continue;
    }
    if (type === "g") continue;
    if (type === "L") {
      pendingPath = data.toString("utf8").replace(/\0.*$/s, "");
      continue;
    }
    if (type === "K") {
      pendingLinkPath = data.toString("utf8").replace(/\0.*$/s, "");
      continue;
    }

    const path = pendingPath ?? (prefix ? `${prefix}/${name}` : name);
    const link = pendingLinkPath ?? linkName;
    pendingPath = undefined;
    pendingLinkPath = undefined;

    if (type === "1" || type === "2") {
      throw new Error(
        `refusing link entry in repository archive: ${path} -> ${link}`,
      );
    }
    if (type !== "0" && type !== "\0" && type !== "5") {
      throw new Error(`refusing unsupported tar entry type ${type} for ${path}`);
    }
    if (type !== "5") {
      if (size > limits.maxFileBytes) {
        throw new Error(`file ${path} exceeds the ${limits.maxFileBytes} byte limit`);
      }
      totalBytes += size;
      if (totalBytes > limits.maxExtractedBytes) {
        throw new Error("repository archive exceeds the extracted size limit");
      }
    }
    entries.push({ path, type, mode, data: Buffer.from(data) });
    if (entries.length > limits.maxFiles) {
      throw new Error("repository archive exceeds the file count limit");
    }
  }
  return entries;
}

function validateEntryPath(rawPath: string): string {
  if (!rawPath || rawPath.includes("\0")) {
    throw new Error(`invalid archive path: ${rawPath}`);
  }
  const path = rawPath.replace(/\\/g, "/");
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path)) {
    throw new Error(`archive path is absolute: ${rawPath}`);
  }
  const segments = path.split("/").filter((segment) => segment !== "" && segment !== ".");
  if (segments.length === 0) return "";
  if (segments.some((segment) => segment === "..")) {
    throw new Error(`archive path escapes the checkout: ${rawPath}`);
  }
  return segments.join("/");
}

/**
 * Extract a gzipped repository tarball into a fresh temp directory.
 * Returns the checkout root and a cleanup that removes it. On any
 * refusal the temp directory is removed before the error propagates.
 */
export function extractRepoArchive(
  archive: Buffer,
  limits: CheckoutLimits = DEFAULT_CHECKOUT_LIMITS,
): Checkout {
  if (archive.length > limits.maxArchiveBytes) {
    throw new Error("repository archive exceeds the download size limit");
  }
  let decompressed: Buffer;
  try {
    decompressed = gunzipSync(archive, {
      maxOutputLength: limits.maxDecompressedBytes,
    });
  } catch (error) {
    throw new Error(
      `repository archive could not be decompressed within limits: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  const entries = parseTar(decompressed, limits)
    .map((entry) => ({ ...entry, path: validateEntryPath(entry.path) }))
    .filter((entry) => entry.path !== "");
  if (entries.length === 0) throw new Error("repository archive is empty");

  // GitHub wraps every tarball in one top-level folder named
  // owner-repo-sha. Strip it when every entry shares that folder.
  const firstSegments = new Set(entries.map((entry) => entry.path.split("/")[0]));
  const hasNested = entries.some((entry) => entry.path.includes("/"));
  const stripTop = firstSegments.size === 1 && hasNested;
  const seen = new Set<string>();

  const dir = mkdtempSync(join(tmpdir(), "fixproof-checkout-"));
  try {
    for (const entry of entries) {
      const relative = stripTop
        ? entry.path.split("/").slice(1).join("/")
        : entry.path;
      if (relative === "") continue;
      const normalized = posix.normalize(relative);
      if (normalized.startsWith("../") || normalized === ".." || normalized.startsWith("/")) {
        throw new Error(`archive path escapes the checkout: ${entry.path}`);
      }
      if (seen.has(normalized)) {
        throw new Error(`duplicate archive path: ${entry.path}`);
      }
      seen.add(normalized);
      const destination = join(dir, ...normalized.split("/"));
      if (destination !== dir && !destination.startsWith(dir + sep)) {
        throw new Error(`archive path escapes the checkout: ${entry.path}`);
      }
      if (entry.type === "5") {
        mkdirSync(destination, { recursive: true });
      } else {
        mkdirSync(dirname(destination), { recursive: true });
        writeFileSync(destination, entry.data);
        chmodSync(destination, entry.mode & 0o111 ? 0o755 : 0o644);
      }
    }
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
  return {
    dir,
    cleanup() {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
