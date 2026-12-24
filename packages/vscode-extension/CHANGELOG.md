# Changelog

## 0.0.4
- Hardening: the usage-file reader takes the file size from the file it has open, and the dashboard page only accepts messages from its own origin.
- New CLI command `tallyscope-ai suggest [usage.jsonl] [today|7d|30d] [claude-code|copilot]` (default: your usage file, last 30 days). It prints every measurement behind the "Ways to reduce cost" rules next to its threshold, including rules that stayed silent, which suggestions would show, and how much data is available (spend, effort, prompt ids). Use it to see how close your own usage is to each threshold.
- New "Top 5 skills" bar chart (Claude Code and GitHub Copilot): skills ordered by use, most used first, with the cost Claude Code reported for the requests made while each skill was active. Skill names come from the `skill.name` attribute on `api_request` events; no setting is needed for built-in, bundled, user-defined and official-marketplace skills. Third-party plugin skills can appear as `third-party` unless `OTEL_LOG_TOOL_DETAILS=1` is set (or Claude Code is v2.1.348 or later). Skill usage is recorded from this version on. GitHub Copilot skills that the model invokes are counted from the skill name on its `execute_tool` spans (checked against Copilot CLI 1.0.129); a skill you start yourself with a slash command may not be counted. Copilot does not tag requests with a skill, so their cost is an estimate (AI Credits of the requests that follow the skill call within the same prompt) and is labelled as such.
- New "Ways to reduce cost" card on the dashboard, for Claude Code and GitHub Copilot. It reads your own usage in the selected period and flags up to five issues: low cache hit rate, context growth within long sessions, a pricier model on light requests, high reasoning effort, cache-write churn (Claude Code), retries from failed attempts, many model calls per prompt, helper-call spend (Claude Code) and one prompt dominating spend. Each shows its evidence and what to do. Savings are shown only where observed spend allows an upper estimate. Needs at least 20 requests in the period.

## 0.0.3
- GitHub Copilot usage (VS Code and Copilot CLI) is collected: the receiver accepts Copilot's OpenTelemetry spans on `/v1/traces`, and can follow Copilot's file exporter output (`tallyscope.copilotFile`). Copilot cost is stored as the AI Credits Copilot reports, never converted to USD. Repository, organisation and user identity fields are never stored.
- New command `Tallyscope AI: Configure GitHub Copilot` points GitHub Copilot in VS Code at the receiver.
- The dashboard has Claude Code and GitHub Copilot tabs, always shown; a tool with no usage yet shows how to connect it, and the Copilot tab has a button that runs the configure command. A line under the tabs says which unit spend is in. Copilot spend is shown in AI Credits wherever Claude Code shows dollars. The status bar shows today's Copilot AI Credits next to Claude Code's cost.
- Failed Copilot model calls (each retry counted) appear under failed attempts, grouped by error type, since Copilot reports no HTTP status. They are never counted as requests, and Copilot reports no AI Credits for them.

## 0.0.2
- The extension now replaces an older receiver left running after an upgrade (the receiver reports its version on `/health`).
- Renamed from TokenLedger to Tallyscope AI.

## 0.0.1
- Status bar, dashboard panel (today, 7 days, 30 days) and text summary for Claude Code usage.
- Local OTLP/HTTP receiver that keeps collecting after VS Code closes.
