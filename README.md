# Tallyscope AI

See what your AI coding agents use: tokens, cost and AI Credits for Claude Code and GitHub Copilot (VS Code and CLI), tracked privately on your own machine.

![Tallyscope AI dashboard, shown with sample data](packages/vscode-extension/media/dashboard.png)

![The GitHub Copilot view of the dashboard, with spend in AI Credits, shown with sample data](packages/vscode-extension/media/dashboard-copilot.png)

*Sample data. Claude Code (top, reported USD) and GitHub Copilot (bottom, reported AI Credits).*

![Top 5 skills and tool usage on the dashboard, shown with sample data](packages/vscode-extension/media/dashboard-skills.png)

*Sample data. The top 5 skills chart, further down the dashboard.*

- `packages/core`: VS Code-independent ingest, ledger and receiver for Claude Code and GitHub Copilot OpenTelemetry (`npm test`; CLI: `node packages/core/bin/tallyscope-ai.js <usage.jsonl|otel-logs.jsonl|copilot-otel.jsonl>`).
- `packages/vscode-extension`: status bar (today's Claude Code cost, Copilot AI Credits and requests), a dashboard panel (including a "Ways to reduce cost" card with suggestions from your own usage) and a text summary. Tails the usage file. The receiver starts automatically when VS Code starts (setting `tallyscope.autostart`), or run `Tallyscope AI: Start receiver`; it is detached, so it keeps collecting after VS Code closes. See Install below.
- Usage file: `~/.tallyscope-ai/usage.jsonl` (override with `TALLYSCOPE_FILE` or the `tallyscope.file` setting). `serve` appends each new request to it and reloads it on startup; readers tail it. Whitelisted usage fields only: no email, account IDs, repository names or prompt content.
- Suggestion diagnostics: `node packages/core/bin/tallyscope-ai.js suggest [usage.jsonl] [today|7d|30d] [claude-code|copilot]` prints each "Ways to reduce cost" rule's measurements beside its threshold (default: your usage file, last 30 days).
- Live receiver: `node packages/core/bin/tallyscope-ai.js serve [port]` (default 4318, loopback only, OTLP `http/json` only; `http/protobuf` is rejected with 415).
  - `/v1/logs`: Claude Code `api_request`, `api_error` and `tool_result` log events. Usage is broken down by `query_source` (main, sdk, auxiliary, generate_session_title, ...).
  - `/v1/traces`: GitHub Copilot `chat` and `execute_tool` spans. Spans from other tools are ignored.
  - `/v1/metrics`: accepted and ignored, to avoid double counting.
  - `TALLYSCOPE_COPILOT_FILE`: optional path to a Copilot file-exporter output to follow (the extension sets it from `tallyscope.copilotFile`).

## Prerequisites

- **Node.js on your PATH** (`node --version` must work in a normal terminal). The extension launches its local receiver with `node`; without it the receiver cannot start. Developed and tested on Node 24.
- **VS Code 1.100 or later.**
- **Telemetry from Claude Code and/or GitHub Copilot pointed at the receiver** (see Configure below).

## Install

```
npm install
npm test
npm run package          # builds dist/ and writes packages/vscode-extension/tallyscope-ai-<version>.vsix
code --install-extension packages/vscode-extension/tallyscope-ai-0.0.4.vsix
```

Then reload the VS Code window. To iterate on the extension without installing it, run `npm run build` and start a development host with `code --extensionDevelopmentPath=packages/vscode-extension .`. The build bundles `tallyscope-ai-core` into `dist/extension.js` and the receiver into `dist/receiver.js` (a separate file, because it runs as its own detached `node` process that outlives VS Code).

## Configure

Every tool sends to the receiver at `http://localhost:4318` (change the port with `tallyscope.port`, and use the same port below). Content capture stays off everywhere: Tallyscope never stores prompts or responses, but the tools would still put them in their own exports.

### Claude Code

Set these, for example in the `env` block of `~/.claude/settings.json`:

```json
{
  "env": {
    "CLAUDE_CODE_ENABLE_TELEMETRY": "1",
    "OTEL_LOGS_EXPORTER": "otlp",
    "OTEL_EXPORTER_OTLP_PROTOCOL": "http/json",
    "OTEL_EXPORTER_OTLP_ENDPOINT": "http://localhost:4318"
  }
}
```

`OTEL_EXPORTER_OTLP_PROTOCOL` must be `http/json`. `OTEL_METRICS_EXPORTER` is optional: metrics are accepted and ignored.

The "Top 5 skills" chart uses the `skill.name` attribute Claude Code puts on each request. Third-party plugin skill names are shown as `third-party` unless you also set `OTEL_LOG_TOOL_DETAILS=1`, which additionally exports tool parameters (Tallyscope still keeps only the skill name).

### GitHub Copilot in VS Code (Copilot Chat)

Run `Tallyscope AI: Configure GitHub Copilot`, or add these to your VS Code user settings:

```json
"chat.agentHost.otel.enabled": true,
"chat.agentHost.otel.exporterType": "otlp-http",
"chat.agentHost.otel.otlpEndpoint": "http://localhost:4318",
"chat.agentHost.otel.otlpProtocol": "http/json"
```

- **Quit and reopen VS Code** afterwards. Copilot Chat runs in the Agent Host, a separate process that a window reload does not restart.
- These are the `chat.agentHost.otel.*` settings, not the older `github.copilot.chat.otel.*` ones. Those apply only to Copilot Chat's deprecated Local mode, which Tallyscope does not support.
- Copilot in VS Code also reads the Copilot CLI's environment variables (below). If you set those too, keep the endpoint the same.
- Leave `chat.agentHost.otel.captureContent` off (the default).

### GitHub Copilot CLI

Set these environment variables:

```
COPILOT_OTEL_ENABLED=true
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318
```

- To set them permanently, then **restart VS Code and any open terminals** (only programs started afterwards see them):
  - Windows (PowerShell): `[Environment]::SetEnvironmentVariable('COPILOT_OTEL_ENABLED', 'true', 'User')` and `[Environment]::SetEnvironmentVariable('OTEL_EXPORTER_OTLP_ENDPOINT', 'http://localhost:4318', 'User')`
  - macOS / Linux: add `export COPILOT_OTEL_ENABLED=true` and `export OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318` to `~/.zshrc` or `~/.bashrc`.
- For one run only: `COPILOT_OTEL_ENABLED=true OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318 copilot ...`
- Use `OTEL_EXPORTER_OTLP_ENDPOINT`: the CLI does not read `COPILOT_OTEL_ENDPOINT` (checked with Copilot CLI 1.0.122). Setting it globally is safe: `http://localhost:4318` is the OpenTelemetry default anyway, and Claude Code exports only when `CLAUDE_CODE_ENABLE_TELEMETRY=1`.
- The CLI's default protocol is `http/json`. If `OTEL_EXPORTER_OTLP_PROTOCOL` is set in your environment, it must be `http/json`.
- Leave `OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT` unset (the default, `NO_CONTENT`).

### GitHub Copilot from a file (optional)

Instead of sending to the receiver, Copilot can write its telemetry to a file: `COPILOT_OTEL_FILE_EXPORTER_PATH=/path/to/copilot-otel.jsonl` for the CLI, or `chat.agentHost.otel.exporterType: "file"` with `chat.agentHost.otel.outfile` in VS Code. Set `tallyscope.copilotFile` to that file and the receiver copies new usage from it into the usage file (the receiver restarts when the setting changes). Setting a file switches Copilot's export to the file, so use either this or the endpoint above, not both.

### Check it works

`curl http://127.0.0.1:4318/health` returns the receiver's version. After a prompt, `Tallyscope AI: Show usage summary` lists requests per tool.

## Dashboard

Click the status bar item, or run `Tallyscope AI: Open dashboard`. Tabs at the top choose the tool: **Claude Code** or **GitHub Copilot**. A tool with no usage yet shows how to connect it (the Copilot tab has a button that runs `Tallyscope AI: Configure GitHub Copilot`). The line under the tabs says which unit spend is in. One filter row (Today, 7 days, 30 days) scopes every tile, chart and table, and `Table view` swaps each chart for its data table. It shows spend, requests, cache hit rate, failed attempts and time to first token; spend over time by model, spend share by model, cache hit rate over time, token mix, spend and requests by query source, tool usage, failed attempts (by HTTP status for Claude Code, by error type for Copilot); and tables of the most expensive sessions and prompts and the last 20 requests.

- **Claude Code cost is as reported by Claude Code** (`cost_usd`). On a subscription plan it is an API-equivalent figure, not a bill.
- **GitHub Copilot spend is in AI Credits as Copilot reports them** (`github.copilot.nano_aiu` / 10⁹, the figure the Copilot CLI prints as "AI Credits"). Never converted to dollars, never added to Claude Code's cost. Copilot's `input_tokens` include cached tokens; they are stored without them, as for Claude Code, so cache hit rate and token mix mean the same for both.
- **Query source** is Claude Code's `query_source` (main, sdk, auxiliary, ...) and Copilot's initiator (`user` for the first model call of a prompt, `agent` for follow-up calls in a tool loop).
- **Prompt, tool and time-to-first-token data is recorded from the version that added it onward.** Older usage in the file has none of these fields, so those views stay empty for it.
- **Failed attempts** are counted separately and never as requests, tokens or spend: Claude Code `api_error` events, and Copilot model calls that failed (each retry is its own attempt; Copilot reports no AI Credits for them).
- Claude Code's telemetry has no project or repository field and no plan-limit or quota figure. GitHub Copilot's does send repository, branch and organisation, but Tallyscope drops them (along with Copilot's pseudonymous user ID), so the dashboard shows no project view. Copilot's premium-request count is not in its telemetry.
- The aggregation lives in `packages/core/src/dashboard.js` (tested); the page in `packages/vscode-extension/media/` only draws it.

Status: the Claude Code log shape is verified against a real Claude Code 2.1.337 session; the GitHub Copilot span shape against VS Code Agent Host (Copilot runtime 1.0.116) and Copilot CLI 1.0.122. Token counts, cost (`cost_usd`) and AI Credits (`github.copilot.nano_aiu`) come from telemetry, never estimated.

## License

MIT. Copyright (c) 2026 Huzaifa Asif. See [LICENSE](LICENSE).
