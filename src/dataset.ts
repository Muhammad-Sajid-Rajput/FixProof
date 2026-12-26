import { FAILURE_CATEGORIES, type EvalCase } from "./types.ts";

/**
 * Dataset validation. A labelled dataset with a duplicate id, an unknown
 * category, or a case with no verification tests would silently corrupt
 * every metric built on it, so loading fails loudly instead.
 */

export class DatasetError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireString(
  record: Record<string, unknown>,
  field: string,
  where: string,
): string {
  const value = record[field];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new DatasetError(`${where}: "${field}" must be a non-empty string`);
  }
  return value;
}

function requireStringArray(
  record: Record<string, unknown>,
  field: string,
  where: string,
  allowEmpty: boolean,
): string[] {
  const value = record[field];
  if (
    !Array.isArray(value) ||
    value.some((item) => typeof item !== "string" || item.trim().length === 0) ||
    (!allowEmpty && value.length === 0)
  ) {
    throw new DatasetError(
      `${where}: "${field}" must be ${allowEmpty ? "an" : "a non-empty"} array of strings`,
    );
  }
  return value as string[];
}

export function validateDataset(raw: unknown): EvalCase[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new DatasetError("dataset must be a non-empty array of cases");
  }
  const seenIds = new Set<string>();
  return raw.map((entry, index) => {
    const where = `case at index ${index}`;
    if (!isRecord(entry)) throw new DatasetError(`${where}: must be an object`);
    const id = requireString(entry, "id", where);
    const named = `case "${id}"`;
    if (seenIds.has(id)) throw new DatasetError(`${named}: duplicate id`);
    seenIds.add(id);

    const groundTruth = entry["groundTruth"];
    if (!isRecord(groundTruth)) {
      throw new DatasetError(`${named}: "groundTruth" must be an object`);
    }
    const category = requireString(groundTruth, "category", named);
    if (!(FAILURE_CATEGORIES as readonly string[]).includes(category)) {
      throw new DatasetError(`${named}: unknown category "${category}"`);
    }

    const verification = entry["verification"];
    if (!isRecord(verification)) {
      throw new DatasetError(`${named}: "verification" must be an object`);
    }

    return {
      id,
      title: requireString(entry, "title", named),
      failingCommand: requireString(entry, "failingCommand", named),
      logExcerpt: requireString(entry, "logExcerpt", named),
      groundTruth: {
        category: category as EvalCase["groundTruth"]["category"],
        rootCause: requireString(groundTruth, "rootCause", named),
        files: requireStringArray(groundTruth, "files", named, false),
        fixSummary: requireString(groundTruth, "fixSummary", named),
      },
      verification: {
        targetedTests: requireStringArray(verification, "targetedTests", named, false),
        regressionTests: requireStringArray(verification, "regressionTests", named, true),
      },
    };
  });
}
