# Going live

Status, 2026-12-30: the GitHub App is registered, incident memory
runs on Neon PostgreSQL with pgvector, and the server is deployed on
Render with the webhook pointed at it. The worker bridge described
below connects a recorded failure to diagnosis, proof, and the
approval page. A first real incident through the full chain is still
the remaining proof, and no live-fix claim is made before it.

## 1. Hosts

- PostgreSQL with pgvector for incident memory. The server reads
  `DATABASE_URL`, applies pending migrations in `db/migrations/`
  idempotently at startup, then loads the approval registry from
  PostgreSQL before listening. `npm run migrate` remains available
  for manual runs. If migration or registry load fails, startup
  fails closed instead of serving with a registry that could lose
  pending approvals.
- A public HTTPS host for the server, so GitHub can deliver webhooks.
  The current host is a Render free web service. Free instances spin
  down when idle, so the first webhook or approval page after a quiet
  period can take around 50 seconds while the service wakes.
- Proof execution on Render runs in local-process mode. That is a
  labelled development fallback, not container isolation, and proof
  cards record the mode. A Docker host and a verified in-Docker run
  are still required before any isolation claim.

## 2. GitHub App registration

Create a GitHub App under the owner account:

- Permissions: contents write, pull requests write, actions read,
  checks read and write, metadata read. No workflow permission, ever.
  After adding Checks to an existing app, accept the permission
  update on each installation or check creation will fail and be
  logged while incidents still register.
- Webhook URL: `https://<host>/webhooks/github`, subscribed to
  workflow run events.
- Generate a webhook secret and a private key. Both go into the host
  environment, never into the repository.

## 3. Environment

```bash
GITHUB_WEBHOOK_SECRET=...   # required, server refuses to start without it
APPROVAL_TOKEN=...          # required for approval pages, long and random
DATABASE_URL=postgres://...
GITHUB_APP_ID=...
GITHUB_APP_PRIVATE_KEY=...  # PEM, newlines escaped as \n
GEMINI_API_KEY=...          # worker bridge diagnosis; without it the
                            # worker is disabled and webhooks only
                            # record incidents
PORT=3000
PUBLIC_BASE_URL=https://<host>  # enables GitHub check notification
```

Start with `npm start`.

## 4. Live flow

1. A completed, failed `workflow_run` webhook is HMAC verified, the
   failing job log is fetched and reduced to a scrubbed excerpt, and
   the occurrence is recorded. The webhook responds immediately.
2. The worker then runs in the background: it downloads the repository
   tarball at the failing commit with the installation token,
   extracts it with path, link, and size guardrails, and runs hybrid
   diagnosis with incident memory. Rules keep the diagnosis category
   when confident; the agent is still asked for a patch.
3. Targeted tests are the discovered `*.test.*` and `*.spec.*` files
   the log names, or the whole discovered set when the log names
   none. The regression leg always runs the whole discovered set.
   Dependencies install only from `package-lock.json`, with lifecycle
   scripts disabled. Without a lockfile, proof runs dependency-free
   and fails honestly if the tests needed packages.
4. Only a proven verdict registers an approval entry and, when
   `PUBLIC_BASE_URL` is set, creates the GitHub check notification
   on the failing commit linking to the clean proof card URL. No patch, no
   discovered tests, an agent failure, or a not-proven verdict all
   end as recorded stops with no approval page and no pull request.
5. Approval opens a draft pull request. Nothing merges automatically.

Honest limits of this flow:

- There is no durable job queue. The worker runs in the server
  process after the webhook responds, so a restart or deploy during
  diagnosis or proof loses that job. The occurrence stays recorded,
  but the incident is not retried automatically.
- Targeted-test discovery only finds `*.test.*` and `*.spec.*`
  files and runs them with `node --test`. Repositories using another
  test runner, or tests that need a build step first, will not be
  proven correctly yet.
- The approval registry persists in PostgreSQL when `DATABASE_URL`
  is set, so pending approvals survive deploys and restarts on hosts
  with an ephemeral filesystem, including Render free. Without
  `DATABASE_URL` it falls back to a local file, and that fallback can
  still lose pending approvals across restarts. Registry writes are
  fire-and-forget with scrubbed error logging, so a database write
  failure is logged and the in-memory entry stays available, but
  that entry would not survive a restart until a later write
  succeeds.
- Proof on Render is local-process mode, as noted above.

## 5. Demo repository proof

Install the app on a seeded demo repository, break its CI on purpose,
and watch one real incident travel: webhook, log fetch, diagnosis,
memory, sandbox proof, approval page, draft PR. Only after that run
is any live claim made, and the measured result joins
`eval/measured.json`.

## Security posture

- Webhooks are HMAC verified before anything is trusted.
- Approval pages require the approval token, compared in constant
  time. Without a configured token they refuse everyone. Open
  `/incidents?token=<APPROVAL_TOKEN>` once: the server sets a signed
  HttpOnly session cookie (SameSite=Lax, Path=/, 7 days, Secure
  behind https) and redirects to the clean `/incidents` URL, so the
  token leaves the address bar, history, and screenshots. The
  decision POST then relies on that cookie; SameSite=Lax keeps
  cross-site POSTs from carrying it, and a mismatched Origin header
  is refused. Rotate the token if it was ever shared in a URL.
- Draft PR creation refuses any incident that is not approved and
  proven, before any API call. There is no merge path.
- Patches may not touch workflow files, and the installation token
  cannot either.
