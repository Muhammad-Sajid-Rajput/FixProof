# GitHub integration and approval

Phase 5 connects FixProof to GitHub with the smallest surface that can
complete one incident end to end.

## Flow

1. A `workflow_run` webhook arrives. The HMAC-SHA256 signature is
   verified in constant time before anything is trusted. Only
   completed runs with a failure conclusion become incidents, and
   ingestion is idempotent: a redelivered webhook records one
   occurrence.
2. The worker bridge takes over in the background: checkout of the
   failing commit from the repository tarball, hybrid diagnosis with
   incident memory, targeted-test discovery, and the proof protocol.
   The webhook itself responds as soon as the occurrence is recorded.
   Duplicate and ignored deliveries never start the worker.
3. Only a proven verdict reaches the approval page. When
   `PUBLIC_BASE_URL` is set, the worker also creates a GitHub check
   named "FixProof: proven fix awaiting approval" on the failing
   commit, conclusion `action_required`, linking to the clean proof
   card URL with no token. Check creation failure is logged and
   never fails the incident. Proof card first,
   with the three proof legs, diagnosis, evidence, and patch. The
   human approves, rejects as incorrect, or rejects by preference.
4. Approval promotes the pattern to verified memory and is the only
   state from which the GitHub client will open a draft pull request.
   There is no merge method in the client at all.

## Least-privilege permissions

The GitHub App requests installation tokens scoped to contents write,
pull requests write, actions read, and metadata read. The check
notification uses a separate token scoped to checks write and
metadata read only, so the owner must grant the app Checks read and
write permission and accept the installation permission update. No workflow
permission: a patch that could edit CI could make its own tests pass,
so workflow files are forbidden in patches and unreachable by token.

## Honest limits

- Webhook log excerpts can arrive in the delivery or be fetched via
  `GitHubAppClient.fetchRunLogs`, with token-shaped secrets scrubbed.
- Pending approvals persist in PostgreSQL when `DATABASE_URL` is set
  (`PostgresApprovalRegistry`, loaded at startup after idempotent
  migrations), so restarts on an ephemeral filesystem cannot lose a
  proven fix awaiting decision. Without `DATABASE_URL`,
  `PersistentApprovalRegistry` falls back to a local file that an
  ephemeral host can still lose. And
  `src/main.ts` wires the worker and `onApproved` when GitHub App
  credentials and a model API key are configured. There is no durable
  job queue yet: the worker runs in-process after the webhook
  responds, so a restart mid-incident loses that job.
- Proof execution labels its mode. A local-process proof is not a
  Docker-isolated proof, and the card says which ran.
- The GitHub App is registered and the server is deployed, but the
  first real incident through the full chain has not run yet. The
  client and worker are tested against fake transports and fixtures,
  including refusal before approval with zero API calls made.
- Checkout extraction refuses link entries, path escapes, and
  oversized archives. Targeted tests are discovered `*.test.*` and
  `*.spec.*` files run with `node --test`; other test runners are
  not supported yet.
- Proof execution on the current Render host is local-process mode,
  not Docker isolation. The proof card labels the mode.

## Demo

`npm run demo` runs one seeded incident through diagnosis, memory,
proof, and approval, and writes the approval page to
`eval/demo-approval.html`.
