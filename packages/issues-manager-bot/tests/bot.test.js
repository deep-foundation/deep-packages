import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  AllocationStore,
  buildProposalMessage,
  fetchGitHubIssues,
  generateCheckInPrompt,
  IssuesManagerBot,
  parseRepoSlug,
  selectDueReminders,
  selectRewardingTasks
} from "../src/index.js";

test("parseRepoSlug validates owner/repo input", () => {
  assert.deepEqual(parseRepoSlug("deep-foundation/deep-packages"), {
    owner: "deep-foundation",
    repo: "deep-packages"
  });
  assert.throws(() => parseRepoSlug("deep-packages"), /owner\/repo/);
});

test("selectRewardingTasks skips assigned and already offered issues", () => {
  const store = new AllocationStore(path.join(os.tmpdir(), `issues-manager-${Date.now()}.json`));
  const offered = {
    number: 1,
    title: "Rewarded task",
    body: "",
    labels: ["reward"],
    assignees: [],
    url: "https://example.test/1"
  };
  store.markOffered(offered);

  const tasks = selectRewardingTasks(
    [
      offered,
      {
        number: 2,
        title: "Rewarded assigned task",
        body: "",
        labels: ["reward"],
        assignees: ["alice"],
        url: "https://example.test/2"
      },
      {
        number: 3,
        title: "Rewarded open task",
        body: "",
        labels: ["help wanted"],
        assignees: [],
        url: "https://example.test/3"
      }
    ],
    { store }
  );

  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].number, 3);
});

test("fetchGitHubIssues normalizes open issues and removes pull requests", async () => {
  const fetchImpl = async (url) => {
    assert.equal(url.searchParams.get("state"), "open");
    return {
      ok: true,
      json: async () => [
        {
          id: 1,
          number: 10,
          title: "Reward issue",
          body: "20000 ₽",
          html_url: "https://example.test/issues/10",
          labels: [{ name: "reward" }],
          assignees: [],
          updated_at: "2026-05-19T00:00:00Z"
        },
        {
          id: 2,
          number: 11,
          title: "PR",
          pull_request: {},
          html_url: "https://example.test/pull/11",
          labels: [],
          assignees: []
        }
      ]
    };
  };

  const issues = await fetchGitHubIssues({
    owner: "deep-foundation",
    repo: "deep-packages",
    labels: ["reward"],
    fetchImpl
  });

  assert.equal(issues.length, 1);
  assert.equal(issues[0].labels[0], "reward");
});

test("selectDueReminders returns assigned issues when the weekly interval elapsed", () => {
  const store = new AllocationStore(path.join(os.tmpdir(), `issues-manager-${Date.now()}-remind.json`));
  const issue = {
    number: 4,
    title: "Assigned reward task",
    body: "",
    labels: ["reward"],
    assignees: ["alice"],
    url: "https://example.test/4"
  };

  store.markReminded(issue, new Date("2026-05-01T00:00:00Z"));
  const reminders = selectDueReminders([issue], {
    store,
    now: new Date("2026-05-09T00:00:00Z"),
    intervalDays: 7
  });

  assert.equal(reminders.length, 1);
});

test("IssuesManagerBot builds a dry-run proposal and records the offered issue", async () => {
  const store = new AllocationStore(path.join(os.tmpdir(), `issues-manager-${Date.now()}-dry.json`));
  const fetchImpl = async () => ({
    ok: true,
    json: async () => [
      {
        id: 1,
        number: 11,
        title: "Issues Manager Bot for GitHub and Discord",
        body: "20000 ₽ can be claimed as a reward.",
        html_url: "https://github.com/deep-foundation/deep-packages/issues/11",
        labels: [{ name: "reward" }],
        assignees: [],
        updated_at: "2026-05-19T00:00:00Z"
      }
    ]
  });

  const bot = new IssuesManagerBot({
    repo: "deep-foundation/deep-packages",
    labels: ["reward"],
    store,
    fetchImpl,
    dryRun: true
  });

  const result = await bot.run();
  assert.equal(result.dryRun, true);
  assert.match(result.content, /Rewarding task candidate/);
  assert.equal(store.hasAllocated(result.candidates[0]), true);
});

test("IssuesManagerBot builds a dry-run reminder for an assigned task", async () => {
  const store = new AllocationStore(path.join(os.tmpdir(), `issues-manager-${Date.now()}-assigned.json`));
  const fetchImpl = async () => ({
    ok: true,
    json: async () => [
      {
        id: 2,
        number: 12,
        title: "Assigned reward task",
        body: "Reward can be claimed.",
        html_url: "https://github.com/deep-foundation/deep-packages/issues/12",
        labels: [{ name: "reward" }],
        assignees: [{ login: "alice" }],
        updated_at: "2026-05-19T00:00:00Z"
      }
    ]
  });

  const bot = new IssuesManagerBot({
    repo: "deep-foundation/deep-packages",
    labels: ["reward"],
    store,
    fetchImpl,
    dryRun: true
  });

  const result = await bot.run();
  assert.equal(result.dryRun, true);
  assert.match(result.content, /Weekly blocker check for alice/);
});

test("generateCheckInPrompt uses OpenAI-compatible responses when configured", async () => {
  const prompt = await generateCheckInPrompt({
    issue: {
      title: "Issues Manager Bot",
      labels: ["reward"]
    },
    fallbackPrompt: "Fallback question?",
    openAiApiKey: "test-key",
    openAiModel: "test-model",
    fetchImpl: async (url, options) => {
      assert.match(url, /chat\/completions$/);
      assert.equal(options.method, "POST");
      return {
        ok: true,
        json: async () => ({
          choices: [{ message: { content: "What specific blocker needs help today?" } }]
        })
      };
    }
  });

  assert.equal(prompt, "What specific blocker needs help today?");
});

test("generateCheckInPrompt falls back without API configuration", async () => {
  const prompt = await generateCheckInPrompt({
    issue: {
      title: "Issues Manager Bot",
      labels: ["reward"]
    },
    fallbackPrompt: "Fallback question?",
    openAiApiKey: "",
    openAiModel: ""
  });

  assert.equal(prompt, "Fallback question?");
});

test("buildProposalMessage includes the task, prompt, and anti-duplicate instruction", () => {
  const message = buildProposalMessage(
    {
      title: "Reward task",
      url: "https://example.test/issues/1"
    },
    "What is blocking progress?"
  );

  assert.match(message, /Reward task/);
  assert.match(message, /What is blocking progress/);
  assert.match(message, /stops offering it to others/);
});
