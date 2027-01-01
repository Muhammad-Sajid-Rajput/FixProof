import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { ApprovalRegistry, type PendingIncident } from "./approval.ts";
import type { IncidentResult } from "../pipeline.ts";

/**
 * Approval registry persistence. Pending incidents must survive a
 * restart, which matters because a human decision can come hours
 * after proof. Only the fields the approval and timeline pages need
 * are persisted; raw proof step output stays out.
 *
 * Two backends share one serialization: the file registry below for
 * local runs, and the PostgreSQL registry in postgres-registry.ts
 * for hosted runs where the filesystem is ephemeral.
 */

export interface StoredEntry {
  repository: string;
  state: PendingIncident["state"];
  patch: PendingIncident["patch"];
  workflowName?: string;
  failingCommand?: string;
  logExcerpt?: string;
  installationId?: number;
  baseBranch?: string;
  baseSha?: string;
  prUrl?: string;
  incident: {
    occurrenceId: string;
    patternId: string;
    diagnosis: IncidentResult["diagnosis"];
    proofCard?: unknown;
    executionMode?: string;
  };
}

export function serializeEntry(entry: PendingIncident): StoredEntry {
  return {
    repository: entry.repository,
    state: entry.state,
    patch: entry.patch,
    workflowName: entry.workflowName,
    failingCommand: entry.failingCommand,
    logExcerpt: entry.logExcerpt,
    installationId: entry.installationId,
    baseBranch: entry.baseBranch,
    baseSha: entry.baseSha,
    prUrl: entry.prUrl,
    incident: {
      occurrenceId: entry.incident.occurrenceId,
      patternId: entry.incident.patternId,
      diagnosis: entry.incident.diagnosis,
      proofCard: entry.incident.proof?.card,
      executionMode: entry.incident.proof?.executionMode,
    },
  };
}

export function deserializeEntry(entry: StoredEntry): PendingIncident {
  return {
    repository: entry.repository,
    state: entry.state,
    patch: entry.patch,
    workflowName: entry.workflowName,
    failingCommand: entry.failingCommand,
    logExcerpt: entry.logExcerpt,
    installationId: entry.installationId,
    baseBranch: entry.baseBranch,
    baseSha: entry.baseSha,
    prUrl: entry.prUrl,
    incident: {
      state: entry.state,
      occurrenceId: entry.incident.occurrenceId,
      patternId: entry.incident.patternId,
      diagnosis: entry.incident.diagnosis,
      proof: entry.incident.proofCard
        ? ({
            card: entry.incident.proofCard,
            executionMode: entry.incident.executionMode ?? "unknown",
          } as IncidentResult["proof"])
        : undefined,
    },
  };
}

export class PersistentApprovalRegistry extends ApprovalRegistry {
  private filePath: string;

  constructor(filePath: string) {
    super();
    this.filePath = filePath;
    if (existsSync(filePath)) {
      const stored = JSON.parse(readFileSync(filePath, "utf8")) as StoredEntry[];
      for (const entry of stored) {
        this.restore(deserializeEntry(entry));
      }
    }
  }

  override add(entry: PendingIncident): void {
    super.add(entry);
    this.save();
  }

  override async decide(
    ...args: Parameters<ApprovalRegistry["decide"]>
  ): ReturnType<ApprovalRegistry["decide"]> {
    const state = await super.decide(...args);
    this.save();
    return state;
  }

  setPrUrl(occurrenceId: string, prUrl: string): void {
    const entry = this.get(occurrenceId);
    if (entry) {
      entry.prUrl = prUrl;
      this.save();
    }
  }

  private save(): void {
    const stored: StoredEntry[] = this.entries().map(serializeEntry);
    writeFileSync(this.filePath, JSON.stringify(stored, null, 2));
  }
}
