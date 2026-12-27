# Going live

What remains between this repository and a live FixProof, in order.

## 1. Hosts

- PostgreSQL with pgvector for incident memory. Apply
  `db/migrations/001_incident_memory.sql`, set `DATABASE_URL`.
- A Docker host for sandbox proof execution. Until a real in-Docker
  run is verified, proof cards label local-process mode.
- A public HTTPS host for the server, so GitHub can deliver webhooks.

## 2. GitHub App registration

Create a GitHub App under the owner account:

- Permissions: contents write, pull requests write, actions read,
  metadata read. No workflow permission, ever.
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
PORT=3000
```

Start with `npm start`.

## 4. Demo repository proof

Install the app on a seeded demo repository, break its CI on purpose,
and watch one real incident travel: webhook, log fetch, diagnosis,
memory, sandbox proof, approval page, draft PR. Only after that run
is any live claim made, and the measured result joins
`eval/measured.json`.

## Security posture

- Webhooks are HMAC verified before anything is trusted.
- Approval pages require the approval token, compared in constant
  time. Without a configured token they refuse everyone.
- Draft PR creation refuses any incident that is not approved and
  proven, before any API call. There is no merge path.
- Patches may not touch workflow files, and the installation token
  cannot either.
