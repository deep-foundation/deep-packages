#!/usr/bin/env node
import { AllocationStore, IssuesManagerBot } from "./index.js";

const options = parseArgs(process.argv.slice(2));

if (!options.repo) {
  console.error("Usage: deep-issues-manager-bot --repo owner/repo [--labels reward,bounty] [--dry-run]");
  process.exit(1);
}

const store = new AllocationStore(options.state ?? process.env.ISSUES_MANAGER_STATE);
const bot = new IssuesManagerBot({
  repo: options.repo,
  labels: options.labels ? options.labels.split(",").map((label) => label.trim()).filter(Boolean) : [],
  store,
  dryRun: Boolean(options.dryRun)
});

const result = await bot.run();
if (result.content) {
  console.log(result.content);
} else {
  console.log(result.reason);
}

function parseArgs(args) {
  const parsed = {};

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--dry-run") {
      parsed.dryRun = true;
      continue;
    }

    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = args[index + 1];
      if (!next || next.startsWith("--")) {
        throw new Error(`Missing value for ${arg}`);
      }
      parsed[key] = next;
      index += 1;
    }
  }

  return parsed;
}
