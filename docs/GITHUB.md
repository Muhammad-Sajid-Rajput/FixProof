# GitHub integration and approval

Phase 5 connects FixProof to GitHub with the smallest surface that can
complete one incident end to end.

## Flow

1. A `workflow_run` webhook arrives. The HMAC-SHA256 signature is
   verified in constant time before anything is trusted. Only
   completed runs with a failure conclusion become incidents, and
   ingestion is idempotent: a redelivered webhook records one
   occurrence.
2. The pipeline diagnoses the failure, records the occurrence and
   pattern in incident memory, and, when a patch is proposed, runs
   the proof protocol in the sandbox.
3. Only a proven verdict reaches the approval page: proof card first,
   with the three proof legs, diagnosis, evidence, and patch. The
   human approves, rejects as incorrect, or rejects by preference.
4. Approval promotes the pattern to verified memory and is the only
   state from which the GitHub client will open a draft pull request.
   There is no merge method in the client at all.

## Least-privilege permissions

The GitHub App requests installation tokens scoped to contents write,
pull requests write, actions read, and metadata read. No workflow
permission: a patch that could edit CI could make its own tests pass,
so workflow files are forbidden in patches and unreachable by token.

## Honest limits

- Webhook log excerpts can arrive in the delivery or be fetched via
  `GitHubAppClient.fetchRunLogs`, with token-shaped secrets scrubbed.
- `PersistentApprovalRegistry` persists pending approvals to disk, and
  `src/main.ts` wires `onApproved` to `createDraftPullRequest` when
  GitHub App credentials are configured; a background job queue between
  webhook ingestion and diagnosis/proof is still pending.
- Proof execution labels its mode. A local-process proof is not a
  Docker-isolated proof, and the card says which ran.
- No live GitHub App is registered yet. The client is tested against
  a fake transport, including refusal before approval with zero API
  calls made.

## Demo

`npm run demo` runs one seeded incident through diagnosis, memory,
proof, and approval, and writes the approval page to
`eval/demo-approval.html`.
