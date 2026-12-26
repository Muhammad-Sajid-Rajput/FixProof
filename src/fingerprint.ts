import { createHash } from "node:crypto";

/**
 * Deterministic failure fingerprinting.
 *
 * The same failure on two CI runs must produce the same fingerprint even
 * though timestamps, absolute runner paths, line numbers, and hashes
 * differ. Incident memory keys on this fingerprint, so stability here is
 * what makes "we have seen this failure before" true instead of hopeful.
 */

const NOISE_PATTERNS: Array<[RegExp, string]> = [
  // ISO timestamps and common log timestamps
  [/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})?/g, "<time>"],
  [/\b\d{2}:\d{2}:\d{2}(\.\d+)?\b/g, "<time>"],
  // Absolute paths (runner workspaces differ per machine): keep the basename
  [/(?:\/[\w.@-]+)+\//g, "<path>/"],
  // Windows paths
  [/(?:[A-Za-z]:\\(?:[\w.@-]+\\)+)/g, "<path>\\"],
  // Line and column numbers drift as code moves
  [/:\d+:\d+\b/g, ":<line>:<col>"],
  [/:\d+\b(?=\s|$|\)|\])/g, ":<line>"],
  // Long hex strings: commit SHAs, hashes, ids
  [/\b[0-9a-f]{16,}\b/gi, "<hash>"],
  // Durations and sizes
  [/\b\d+(\.\d+)?\s?(ms|s|m|kb|mb|gb)\b/gi, "<measure>"],
  // Memory addresses
  [/0x[0-9a-f]+\b/gi, "<addr>"],
];

const SIGNAL_PATTERN =
  /(error|failed|failure|exception|cannot|not found|undefined is not|is not a function|expected|assertion|TS\d{4}|eslint|timed out|timeout)/i;

export function normalizeLog(log: string): string {
  let normalized = log;
  for (const [pattern, replacement] of NOISE_PATTERNS) {
    normalized = normalized.replace(pattern, replacement);
  }
  return normalized
    .split("\n")
    .map((line) => line.trim().replace(/\s+/g, " "))
    .filter((line) => line.length > 0)
    .join("\n");
}

/**
 * The signal lines of a log: lines that carry failure meaning, with noise
 * stripped. Falls back to the whole normalized log when nothing matches,
 * so a fingerprint is never built from an empty string.
 */
export function signalLines(log: string): string[] {
  const lines = normalizeLog(log).split("\n");
  const signal = lines.filter((line) => SIGNAL_PATTERN.test(line));
  return signal.length > 0 ? signal : lines;
}

export function fingerprint(log: string): string {
  const material = signalLines(log).join("\n").toLowerCase();
  return createHash("sha256").update(material).digest("hex").slice(0, 16);
}
