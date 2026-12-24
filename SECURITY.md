# Security policy

## Supported versions

| Version | Supported |
| --- | --- |
| 0.8.x | Yes |

## Report a vulnerability

Do not open a public issue for a security problem. Use the private
vulnerability report form on GitHub (Security tab → "Report a vulnerability").
Include the version, the steps to reproduce, and the impact. We aim to reply
within 5 working days.

## Security model

- **Local use only.** `ruvi serve` binds to `127.0.0.1` by default. Do not use
  `--host 0.0.0.0` or put the server behind a public proxy. The server has no
  user accounts. It protects state-changing API calls with a token and checks
  Origin, Host and Content-Type. A new random token is generated for each
  `ruvi serve` process and printed at startup. It is not written to disk.
- **Test files are code.** Anyone who can write a YAML test inside the tests
  folder can choose a platform and target, for example an Electron executable.
  Only run RUVI on projects and tests you trust. The server and the MCP server
  limit file paths to the tests folder and only allow http(s) URLs for web
  targets.
- **MCP server.** `ruvi mcp` uses stdio and runs with your user rights. The
  same path, URL and output limits apply.
- **AI models and data flow.** RUVI sends screenshots, page text, run memory,
  and git diffs to the model endpoint in `MIDSCENE_MODEL_BASE_URL`. With a
  local Ollama model, this stays on your machine. With a cloud endpoint, the
  data leaves your machine. Reports and logs stay local unless you share them.
  Optional integrations send data only when enabled: bug export sends bug
  details and screenshots to `api.github.com` or `api.linear.app`; PR comments
  send run details to `api.github.com`; the hosted one-time-code providers read
  messages through `api.mailslurp.com` or `api.twilio.com`; and Slack alerts go
  to your webhook URL. The `ollama.com` and `maestro.mobile.dev` links in help
  text are install references only; RUVI sends no app data there.
- **Secrets.** Use `secret: true` on `fill`/`input` steps and `{{env.NAME}}` in
  YAML. Secret values are masked in reports, console output, memory, and PR
  comments. A password in plain YAML is not secret. Values captured by `email`
  and `sms` steps (for example OTP codes) are saved in `result.queries` and in
  reports unless you add `secret: true` to the step.
- **Local test inbox.** `ruvi inbox` has no login and no TLS. By default it
  listens on `127.0.0.1` only and keeps at most 500 messages in memory. A
  non-local `--host` bind needs `RUVI_INBOX_TOKEN`, which the HTTP API then
  requires in the `x-ruvi-inbox-token` header. Like `ruvi serve`, it checks
  Host and Origin headers and the Content-Type of POST bodies. It
  accepts `application/json` and provider form posts
  (`application/x-www-form-urlencoded`), and rejects bodies over 200 KB with
  413. Do not expose its ports.

## Known dependency advisories

`npm audit` reports advisories in the transitive `@midscene/*` tree
(see `npm audit --omit=dev`). The suggested fixes are downgrades, so they are
not applied here. We track them upstream and will update `@midscene/*` when a
fixed release exists.
