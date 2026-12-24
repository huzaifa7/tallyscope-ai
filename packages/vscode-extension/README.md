# Tallyscope AI for VS Code

A local-first dashboard for your Claude Code and GitHub Copilot usage. Nothing leaves your machine.

![Tallyscope AI dashboard, shown with sample data](media/dashboard.png)

*Sample data. The dashboard shows spend, requests, cache hit rate, failed attempts and time to first token, suggestions for reducing cost, charts by model, query source, tool and skill, and tables of your most expensive sessions and prompts.*

![The GitHub Copilot view of the dashboard, with spend in AI Credits, shown with sample data](media/dashboard-copilot.png)

*Sample data. The GitHub Copilot tab: the same dashboard, with spend in AI Credits as Copilot reports them.*

![Top 5 skills and tool usage on the dashboard, shown with sample data](media/dashboard-skills.png)

*Sample data. The top 5 skills chart.*

## Suggestions and skills

- **Ways to reduce cost** flags up to five patterns in your own usage, such as a low cache hit rate or a pricier model handling light requests. It needs at least 20 requests in the selected period.
- **Top 5 skills** shows the most used skills with their cost. For Claude Code the cost is what it reports for requests made while the skill was active. Third-party plugin skills can appear as `third-party` unless you set `OTEL_LOG_TOOL_DETAILS=1`, which also exports tool parameters (Tallyscope keeps only the skill name).
- For GitHub Copilot the skill cost is an estimate, and only skills the model invokes are counted: a skill you start with a slash command may be missed.

## Prerequisites

- **Node.js on your PATH.** The extension starts a small local receiver with `node`, so `node --version` must work in a normal terminal.
- **Telemetry from at least one tool pointed at the receiver** (see below). The receiver listens on `http://localhost:4318`; if you change `tallyscope.port`, use that port below.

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

### GitHub Copilot in VS Code (Copilot Chat)

Run `Tallyscope AI: Configure GitHub Copilot`, then **quit and reopen VS Code** (a window reload is not enough). The command adds these to your user settings, which you can also set by hand:

```json
"chat.agentHost.otel.enabled": true,
"chat.agentHost.otel.exporterType": "otlp-http",
"chat.agentHost.otel.otlpEndpoint": "http://localhost:4318",
"chat.agentHost.otel.otlpProtocol": "http/json"
```

The older `github.copilot.chat.otel.*` settings apply only to Copilot Chat's deprecated Local mode and are not supported.

### GitHub Copilot CLI

Set these environment variables, then restart VS Code and any open terminals:

```
COPILOT_OTEL_ENABLED=true
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318
```

- **Windows (PowerShell), permanently:** `[Environment]::SetEnvironmentVariable('COPILOT_OTEL_ENABLED', 'true', 'User')` and `[Environment]::SetEnvironmentVariable('OTEL_EXPORTER_OTLP_ENDPOINT', 'http://localhost:4318', 'User')`
- **macOS / Linux:** add `export COPILOT_OTEL_ENABLED=true` and `export OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318` to `~/.zshrc` or `~/.bashrc`.
- Use `OTEL_EXPORTER_OTLP_ENDPOINT`, not `COPILOT_OTEL_ENDPOINT`: the CLI does not read the latter. Setting it globally is safe (`http://localhost:4318` is the OpenTelemetry default), and Copilot in VS Code reads the same variables.
- If `OTEL_EXPORTER_OTLP_PROTOCOL` is set in your environment, it must be `http/json` (the CLI's default).

### GitHub Copilot from a file (optional)

If Copilot writes its telemetry to a file instead (`COPILOT_OTEL_FILE_EXPORTER_PATH` for the CLI, or `chat.agentHost.otel.exporterType: "file"` with `chat.agentHost.otel.outfile` in VS Code), set `tallyscope.copilotFile` to that file. The receiver copies new usage from it. A file replaces sending to the receiver, so use one or the other.

Leave Copilot's content capture off (it is off by default). Tallyscope never stores content, but Copilot would still put it in its own export.

## Use

- The status bar shows today's Claude Code cost, today's Copilot AI Credits (once Copilot data exists) and the request count. Click it to open the dashboard.
- Tabs at the top of the dashboard choose the tool: **Claude Code** or **GitHub Copilot**. A tool with no usage yet shows how to connect it.
- `Tallyscope AI: Open dashboard`, `Tallyscope AI: Show usage summary`, `Tallyscope AI: Start receiver` and `Tallyscope AI: Configure GitHub Copilot` are in the command palette.
- The receiver starts automatically with VS Code (setting `tallyscope.autostart`) and keeps running after VS Code closes. Usage is stored in `~/.tallyscope-ai/usage.jsonl`.

## Settings

| Setting | Default | What it does |
|---|---|---|
| `tallyscope.autostart` | `true` | Start the local receiver when VS Code starts. |
| `tallyscope.port` | `4318` | Port the receiver listens on (loopback only). |
| `tallyscope.file` | empty | Usage file. Empty means `~/.tallyscope-ai/usage.jsonl`. |
| `tallyscope.copilotFile` | empty | Optional. A GitHub Copilot export file to copy usage from. Not needed when Copilot sends to the receiver directly. |

## Privacy

Everything stays on your machine. The receiver listens on `127.0.0.1` only and makes no network requests. The extension sends no telemetry of its own. The usage file holds token counts, model names, spend and timings: no prompts, responses, tool inputs, file paths, repository names or account identity. GitHub Copilot sends repository, branch, organisation and a pseudonymous user ID with its telemetry; Tallyscope drops all of them.

## Notes

- **Claude Code cost** is as reported by Claude Code (`cost_usd`). On a subscription plan it is an API-equivalent figure, not a bill.
- **GitHub Copilot spend** is shown in **AI Credits**, exactly as Copilot reports them (the same figure the Copilot CLI prints). Copilot does not report dollars, and Tallyscope never converts or estimates. Dollars and AI Credits are never added together.
- **Failed attempts** are never counted as requests or spend. Claude Code's are grouped by HTTP status; Copilot's by error type, with each retry counted.
- Copilot's premium-request count is not in its telemetry, so it is not shown.
