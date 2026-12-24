# Integrations: inbox, Slack, GitHub, Linear, MCP

## Email and SMS steps

`email` and `sms` steps read a code or link from a mailbox and save it in a
variable for later steps:

```yaml
steps:
  - email: { name: otp, to: "buyer@example.com", subject: "code", regex: "([0-9]{6})" }
  - fill: { selector: "#code", value: "{{otp}}" }
  - sms: { name: smsCode, from: "+1555", regex: "([0-9]{6})" }
```

Common fields: `name` (variable name), `regex` (capture group 1 is saved),
optional `to`, `from`, `subject`, and a timeout if supported by the provider.

### Local test inbox (default)

```bash
node dist/cli.js inbox      # SMTP on 127.0.0.1:1025, HTTP on 127.0.0.1:8025
```

- Point your app's mail settings at SMTP `127.0.0.1:1025` (no login, no TLS).
- Post SMS messages as JSON to `http://127.0.0.1:8025/api/sms`:
  `{"from":"+1555...","to":"+1555...","text":"Code 123456"}`
- The inbox also accepts webhooks:
  - `POST /api/messages` takes JSON, Mailgun-style, or SendGrid-style email
    posts.
  - `POST /api/sms` takes JSON or Twilio form posts (`From`, `To`, `Body`).
- Webhook and API checks: an unknown `Host` header gets 421, a cross-origin
  write gets 403, JSON posts need `Content-Type: application/json`, and form
  posts need `application/x-www-form-urlencoded`. Bodies over 200 KB get 413.
  Webhook providers and the CLI send no `Origin` header, so they keep working.
- Read/clear with `GET /api/messages`, `DELETE /api/messages`,
  `GET /api/sms`, `DELETE /api/sms`. `GET /health` is a health check.
- Emails are kept in memory until the inbox stops. The inbox is for tests
  only: no TLS, no login.
- Steps use `RUVI_INBOX_URL` (default `http://127.0.0.1:8025`).

### Real providers

Set these in `.env` (see `.env.example`). `node dist/cli.js doctor` shows the
active providers and names any missing setting.

| Provider | Variables |
| --- | --- |
| MailSlurp (`RUVI_EMAIL_PROVIDER=mailslurp`) | `RUVI_MAILSLURP_API_KEY`, `RUVI_MAILSLURP_INBOX_ID` (optional `RUVI_MAILSLURP_BASE_URL` for tests) |
| IMAP (`RUVI_EMAIL_PROVIDER=imap`) | `RUVI_IMAP_HOST`, `RUVI_IMAP_USER`, `RUVI_IMAP_PASS` (optional `RUVI_IMAP_PORT`, `RUVI_IMAP_TLS`, `RUVI_IMAP_MAILBOX`) |
| Twilio (`RUVI_SMS_PROVIDER=twilio`) | `RUVI_TWILIO_ACCOUNT_SID`, `RUVI_TWILIO_AUTH_TOKEN`, `RUVI_TWILIO_TO` (optional `RUVI_TWILIO_API_BASE` for tests) |

Status: MailSlurp and Twilio were tested against local mock HTTP servers (API
key header, Basic auth, `To` filter, parsing the code). IMAP was tested for
its missing-setting and connection-error messages only. Real MailSlurp,
Twilio, and IMAP accounts were not tested in this build.

## Slack notifications

Post a short failure summary when a run fails or a quarantined test fails:

```bash
node dist/cli.js run tests/ --slack https://hooks.slack.com/services/...
# or set RUVI_SLACK_WEBHOOK in .env
```

Status: tested against a local mock webhook, not a real Slack workspace.

## GitHub pull request comment

```bash
GITHUB_TOKEN=... GITHUB_REPOSITORY=owner/repo node dist/cli.js run tests/ --pr-comment --pr 12
```

In GitHub Actions on `pull_request`, `GITHUB_REF` fills in the PR number when
`--pr` is omitted. Posts a Markdown result table. Token needs `pull-requests:
write`. Status: mock-tested only.

## GitHub Issues and Linear issues from explore

```bash
node dist/cli.js export latest --github --label explore --dry-run   # preview
node dist/cli.js export latest --github
node dist/cli.js export latest --linear
```

Needs: `GITHUB_TOKEN` + `GITHUB_REPOSITORY` (GitHub), `LINEAR_API_KEY` +
`LINEAR_TEAM_ID` (Linear). Evidence images are uploaded to a GitHub branch
`ruvi/evidence/<explore-id>` or through Linear's `fileUpload` API. `--no-upload-evidence`
skips uploads and lists local paths. More in [explore.md](explore.md#export-bugs).
Status: mock-tested only.

## Draft pull request from explore

```bash
node dist/cli.js explore <url> --brief "..." --open-pr
```

Saves the cases as tests and opens a draft PR: creates a branch from the base
branch, commits the test files through the GitHub API, and opens the draft PR.
Needs `GITHUB_TOKEN`, `GITHUB_REPOSITORY`, and a base branch
(`--base`, default `main`). Status: mock-tested only.

## MCP server (for AI coding agents)

```bash
node dist/cli.js mcp
```

Starts a Model Context Protocol server on stdio with five tools:

- `ruvi_list_tests`
- `ruvi_run_test`
- `ruvi_generate_test`
- `ruvi_explore`
- `ruvi_model_status`

Example config for an MCP client:

```json
{
  "mcpServers": {
    "ruvi": { "command": "node", "args": ["dist/cli.js", "mcp"] }
  }
}
```

MCP file paths are limited to the tests folder, and page URLs must use `http`
or `https`.

## CI

`node dist/cli.js init` writes `.github/workflows/ruvi.yml` and
`tests/example.yaml`. The workflow installs Chromium, runs tests with
`--junit ruvi-junit.xml`, and uploads `runs/` as an artifact. For AI steps in
CI, [install the platform adapter](install.md#optional-ai-engines) after
`npm ci` and add secrets `MIDSCENE_MODEL_NAME`, `MIDSCENE_MODEL_API_KEY`,
`MIDSCENE_MODEL_BASE_URL`, and optionally `MIDSCENE_MODEL_FAMILY`.

Useful CI options: `--junit file` (or `-` to print), `--shard N/M`,
`--parallel N`, `--retries N`, `--changed`, `--include-quarantined`, `--slack`.

Status: workflow files and helpers were checked locally; no real GitHub
Actions run was done in this build.
