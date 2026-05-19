# @deep-foundation/issues-manager-bot

MVP package for [deep-foundation/deep-packages#11](https://github.com/deep-foundation/deep-packages/issues/11): a GitHub and Discord issue manager bot that proposes rewarding tasks, checks what blocks assigned developers, and avoids offering a task after it has been allocated.

## Features

- Fetch open GitHub issues from a configured repository query.
- Prefer rewarding tasks by label or issue text.
- Skip already assigned issues and issues recorded as allocated in local state.
- Rotate AI-style check-in prompts without repeating the same wording.
- Generate developer blocker reminders on a weekly cadence.
- Post proposals or reminders to Discord through a webhook.
- Run safely in `--dry-run` mode for review and cron testing.

The package uses only Node.js built-ins so it can be reviewed without dependency setup.

## Install

```bash
npm install @deep-foundation/issues-manager-bot
```

For local review from this repository:

```bash
cd packages/issues-manager-bot
npm test
node src/cli.js --dry-run --repo deep-foundation/deep-packages --labels reward,help\ wanted
```

## Configuration

Environment variables:

| Name | Required | Description |
| --- | --- | --- |
| `GITHUB_TOKEN` | Yes for private/high-rate access | GitHub token used for issue reads. Public repos can run without it at lower rate limits. |
| `DISCORD_WEBHOOK_URL` | Yes unless `--dry-run` | Discord webhook where the bot posts proposals/reminders. |
| `OPENAI_API_KEY` | Optional | Enables AI-generated prompt variation through an OpenAI-compatible chat completions endpoint. |
| `OPENAI_MODEL` | Optional | Chat model to use for prompt variation. If omitted, deterministic prompt rotation is used. |
| `OPENAI_BASE_URL` | Optional | OpenAI-compatible API base URL. Defaults to `https://api.openai.com/v1`. |
| `ISSUES_MANAGER_STATE` | Optional | Path to a JSON state file. Defaults to `.issues-manager-bot-state.json`. |

CLI options:

```bash
deep-issues-manager-bot \
  --repo deep-foundation/deep-packages \
  --labels reward,help\ wanted \
  --dry-run
```

## How It Works

1. `fetchGitHubIssues()` reads open issues for a repository.
2. `selectRewardingTasks()` filters for tasks that look rewarding and are not assigned.
3. `AllocationStore` remembers which issues have already been offered or assigned.
4. Assigned tasks are checked against a weekly reminder interval before new tasks are proposed.
5. `IssuesManagerBot.run()` builds a Discord-ready proposal or blocker-reminder message with a rotating question.
6. `postDiscordMessage()` sends the message, unless the bot is in dry-run mode.

## Review Notes

This is deliberately an MVP package:

- It does not mutate GitHub issues.
- It does not assign developers automatically.
- It can use OpenAI-compatible chat completions for varied questions, but does not require OpenAI to run.
- It stores allocation state locally so duplicate proposals are avoided between cron runs.

The package is small enough to review quickly while covering the bounty's requested MVP behavior.
