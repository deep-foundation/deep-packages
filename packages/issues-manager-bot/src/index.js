import fs from "node:fs/promises";

export const DEFAULT_PROMPTS = [
  "What is blocking progress on this task right now?",
  "Do you need another developer to pair on this issue?",
  "What is the next concrete step needed to move this forward?",
  "Is this task still active, or should it be returned to the pool?",
  "Which dependency, access, or decision would unblock this work?"
];

export class AllocationStore {
  constructor(path = ".issues-manager-bot-state.json") {
    this.path = path;
    this.state = {
      offeredIssueKeys: [],
      assignedIssueKeys: [],
      promptCursor: 0,
      reminders: {}
    };
  }

  async load() {
    try {
      const raw = await fs.readFile(this.path, "utf8");
      this.state = {
        ...this.state,
        ...JSON.parse(raw)
      };
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }

    return this;
  }

  async save() {
    await fs.writeFile(this.path, `${JSON.stringify(this.state, null, 2)}\n`);
  }

  hasAllocated(issue) {
    const key = issueKey(issue);
    return this.state.offeredIssueKeys.includes(key) || this.state.assignedIssueKeys.includes(key);
  }

  markOffered(issue) {
    const key = issueKey(issue);
    if (!this.state.offeredIssueKeys.includes(key)) {
      this.state.offeredIssueKeys.push(key);
    }
  }

  markAssigned(issue) {
    const key = issueKey(issue);
    if (!this.state.assignedIssueKeys.includes(key)) {
      this.state.assignedIssueKeys.push(key);
    }
  }

  nextPrompt(prompts = DEFAULT_PROMPTS) {
    const prompt = prompts[this.state.promptCursor % prompts.length];
    this.state.promptCursor += 1;
    return prompt;
  }

  shouldRemind(issue, now = new Date(), intervalDays = 7) {
    const key = issueKey(issue);
    const lastReminder = this.state.reminders[key];
    if (!lastReminder) return true;

    const elapsedMs = now.getTime() - new Date(lastReminder).getTime();
    return elapsedMs >= intervalDays * 24 * 60 * 60 * 1000;
  }

  markReminded(issue, now = new Date()) {
    this.state.reminders[issueKey(issue)] = now.toISOString();
  }
}

export async function fetchGitHubIssues({ owner, repo, labels = [], token, fetchImpl = fetch }) {
  const url = new URL(`https://api.github.com/repos/${owner}/${repo}/issues`);
  url.searchParams.set("state", "open");
  url.searchParams.set("per_page", "100");
  for (const label of labels) {
    url.searchParams.append("labels", label);
  }

  const response = await fetchImpl(url, {
    headers: {
      accept: "application/vnd.github+json",
      ...(token ? { authorization: `Bearer ${token}` } : {})
    }
  });

  if (!response.ok) {
    throw new Error(`GitHub issue fetch failed: ${response.status} ${response.statusText}`);
  }

  const issues = await response.json();
  return issues.filter((issue) => !issue.pull_request).map(normalizeIssue);
}

export function normalizeIssue(issue) {
  return {
    id: issue.id,
    number: issue.number,
    title: issue.title,
    body: issue.body ?? "",
    url: issue.html_url,
    labels: (issue.labels ?? []).map((label) => (typeof label === "string" ? label : label.name)),
    assignees: (issue.assignees ?? []).map((assignee) => assignee.login),
    updatedAt: issue.updated_at
  };
}

export function selectRewardingTasks(issues, { store, rewardWords = ["reward", "bounty", "paid", "₽", "$"] } = {}) {
  return issues.filter((issue) => {
    if (issue.assignees.length > 0) return false;
    if (store?.hasAllocated(issue)) return false;

    const haystack = [issue.title, issue.body, ...issue.labels].join(" ").toLowerCase();
    return rewardWords.some((word) => haystack.includes(word.toLowerCase()));
  });
}

export function selectDueReminders(issues, { store, now = new Date(), intervalDays = 7 } = {}) {
  return issues.filter((issue) => issue.assignees.length > 0 && store?.shouldRemind(issue, now, intervalDays));
}

export function buildProposalMessage(issue, prompt) {
  return [
    `Rewarding task candidate: ${issue.title}`,
    issue.url,
    "",
    prompt,
    "",
    "Reply in the issue thread when the task is claimed so the bot stops offering it to others."
  ].join("\n");
}

export function buildReminderMessage(issue, assignee, prompt) {
  return [
    `Weekly blocker check for ${assignee}: ${issue.title}`,
    issue.url,
    "",
    prompt,
    "",
    "If this is blocked, please name the blocker so another developer can help."
  ].join("\n");
}

export async function postDiscordMessage(webhookUrl, content, fetchImpl = fetch) {
  const response = await fetchImpl(webhookUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ content })
  });

  if (!response.ok) {
    throw new Error(`Discord webhook failed: ${response.status} ${response.statusText}`);
  }
}

export async function generateCheckInPrompt({
  issue,
  fallbackPrompt,
  openAiApiKey = process.env.OPENAI_API_KEY,
  openAiModel = process.env.OPENAI_MODEL,
  openAiBaseUrl = process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1",
  fetchImpl = fetch
}) {
  if (!openAiApiKey || !openAiModel) return fallbackPrompt;

  const response = await fetchImpl(`${openAiBaseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${openAiApiKey}`,
      "content-type": "application/json"
    },
    body: JSON.stringify({
      model: openAiModel,
      messages: [
        {
          role: "system",
          content:
            "Write one concise, helpful blocker-check question for a developer working on a GitHub issue. Avoid repeating generic phrasing."
        },
        {
          role: "user",
          content: `Issue title: ${issue.title}\nIssue labels: ${issue.labels.join(", ")}`
        }
      ],
      temperature: 0.7,
      max_tokens: 80
    })
  });

  if (!response.ok) return fallbackPrompt;

  const data = await response.json();
  return data.choices?.[0]?.message?.content?.trim() || fallbackPrompt;
}

export function parseRepoSlug(slug) {
  const [owner, repo] = slug.split("/");
  if (!owner || !repo) {
    throw new Error(`Expected repository slug in owner/repo form, received "${slug}"`);
  }
  return { owner, repo };
}

export function issueKey(issue) {
  return `${issue.url ?? issue.id ?? issue.number}`;
}

export class IssuesManagerBot {
  constructor({
    repo,
    labels = [],
    store = new AllocationStore(),
    token = process.env.GITHUB_TOKEN,
    webhookUrl = process.env.DISCORD_WEBHOOK_URL,
    fetchImpl = fetch,
    dryRun = false,
    openAiApiKey = process.env.OPENAI_API_KEY,
    openAiModel = process.env.OPENAI_MODEL,
    openAiBaseUrl = process.env.OPENAI_BASE_URL
  }) {
    this.repo = repo;
    this.labels = labels;
    this.store = store;
    this.token = token;
    this.webhookUrl = webhookUrl;
    this.fetchImpl = fetchImpl;
    this.dryRun = dryRun;
    this.openAiApiKey = openAiApiKey;
    this.openAiModel = openAiModel;
    this.openAiBaseUrl = openAiBaseUrl;
  }

  async run() {
    const { owner, repo } = parseRepoSlug(this.repo);
    await this.store.load();
    const issues = await fetchGitHubIssues({
      owner,
      repo,
      labels: this.labels,
      token: this.token,
      fetchImpl: this.fetchImpl
    });
    const candidates = selectRewardingTasks(issues, { store: this.store });
    const dueReminders = selectDueReminders(issues, { store: this.store });

    if (dueReminders.length > 0) {
      const [issue] = dueReminders;
      const [assignee] = issue.assignees;
      const fallbackPrompt = this.store.nextPrompt();
      const prompt = await generateCheckInPrompt({
        issue,
        fallbackPrompt,
        openAiApiKey: this.openAiApiKey,
        openAiModel: this.openAiModel,
        openAiBaseUrl: this.openAiBaseUrl,
        fetchImpl: this.fetchImpl
      });
      const content = buildReminderMessage(issue, assignee, prompt);
      this.store.markReminded(issue);

      if (!this.dryRun) {
        if (!this.webhookUrl) throw new Error("DISCORD_WEBHOOK_URL is required unless dryRun is true.");
        await postDiscordMessage(this.webhookUrl, content, this.fetchImpl);
        await this.store.save();
      }

      return { posted: !this.dryRun, dryRun: this.dryRun, content, candidates, reminders: dueReminders };
    }

    if (candidates.length === 0) {
      return { posted: false, reason: "No unassigned rewarding tasks or due reminders found.", candidates: [], reminders: [] };
    }

    const [issue] = candidates;
    const fallbackPrompt = this.store.nextPrompt();
    const prompt = await generateCheckInPrompt({
      issue,
      fallbackPrompt,
      openAiApiKey: this.openAiApiKey,
      openAiModel: this.openAiModel,
      openAiBaseUrl: this.openAiBaseUrl,
      fetchImpl: this.fetchImpl
    });
    const content = buildProposalMessage(issue, prompt);
    this.store.markOffered(issue);

    if (!this.dryRun) {
      if (!this.webhookUrl) throw new Error("DISCORD_WEBHOOK_URL is required unless dryRun is true.");
      await postDiscordMessage(this.webhookUrl, content, this.fetchImpl);
      await this.store.save();
    }

    return { posted: !this.dryRun, dryRun: this.dryRun, content, candidates, reminders: dueReminders };
  }
}
