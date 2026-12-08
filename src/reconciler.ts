import type { Logger } from "pino";
import type { Workflow } from "./config.js";
import type { Dispatcher } from "./dispatcher.js";
import type { GitHubClient, GitHubIssue } from "./github.js";

interface ReconcilerOptions {
  workflows: Workflow[];
  githubClient: GitHubClient;
  dispatcher: Dispatcher;
  logger: Logger;
}

const IDLE_INTERVAL_MS = 60_000;
const BUSY_INTERVAL_MS = 120_000;

export class Reconciler {
  private readonly workflows: Workflow[];
  private readonly triggerMap: Map<string, Workflow>;
  private readonly inProgressLabels: Set<string>;
  private readonly defaultWorkflow: Workflow;
  private readonly githubClient: GitHubClient;
  private readonly dispatcher: Dispatcher;
  private readonly logger: Logger;
  private timer: NodeJS.Timeout | null = null;
  private inFlightScan: Promise<void> | null = null;
  private started = false;

  constructor(options: ReconcilerOptions) {
    this.workflows = options.workflows;
    this.githubClient = options.githubClient;
    this.dispatcher = options.dispatcher;
    this.logger = options.logger.child({ module: "reconciler" });
    this.defaultWorkflow = this.workflows[0]!;

    // Build trigger label → workflow map
    this.triggerMap = new Map();
    for (const w of this.workflows) {
      this.triggerMap.set(w.config.ready_label, w);
    }

    // Collect all in-progress labels
    this.inProgressLabels = new Set(
      this.workflows.map((w) => w.config.in_progress_label)
    );
  }

  start(): void {
    if (this.started) {
      return;
    }

    this.started = true;
    const triggerLabels = this.workflows.map((w) => w.config.ready_label);
    this.logger.info(
      {
        workflows: this.workflows.map((w) => w.name),
        trigger_labels: triggerLabels,
        in_progress_labels: [...this.inProgressLabels],
        poll_interval_s: this.defaultWorkflow.config.poll_interval
      },
      "reconciler started"
    );
    this.scheduleNext(0);
  }

  async stop(): Promise<void> {
    if (!this.started) {
      return;
    }

    this.started = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }

    if (this.inFlightScan) {
      await this.inFlightScan;
    }

    this.logger.info("reconciler stopped");
  }

  private scheduleNext(delayMs: number): void {
    if (!this.started) {
      return;
    }

    if (this.timer) {
      clearTimeout(this.timer);
    }

    this.timer = setTimeout(() => {
      this.timer = null;
      if (!this.started) {
        return;
      }
      this.inFlightScan = this.runSingleScan()
        .catch((error) => {
          this.logger.error({ err: error }, "reconciler scan crashed");
        })
        .finally(() => {
          this.inFlightScan = null;
        });
    }, delayMs);
  }

  private matchWorkflow(issue: GitHubIssue): Workflow | null {
    // Priority 1: trigger label match
    for (const label of issue.labels) {
      const w = this.triggerMap.get(label);
      if (w) return w;
    }

    // Priority 2: in-progress label match (resume after restart)
    for (const label of issue.labels) {
      if (this.inProgressLabels.has(label)) {
        return this.defaultWorkflow;
      }
    }

    return null;
  }

  private async runSingleScan(): Promise<void> {
    const scanStartedAt = Date.now();

    const allIssues = await this.githubClient.listOpenIssues();

    let newTasks = 0;
    const submittedIssueNumbers: number[] = [];

    for (const issue of allIssues) {
      if (this.dispatcher.isKnown(issue.number)) {
        continue;
      }

      const workflow = this.matchWorkflow(issue);
      if (!workflow) {
        continue;
      }

      const accepted = this.dispatcher.submit(issue, workflow);
      if (accepted) {
        newTasks += 1;
        submittedIssueNumbers.push(issue.number);
      }
    }

    const currentIssue = this.dispatcher.getCurrentIssueNumber();
    const nextDelayMs = currentIssue !== null ? BUSY_INTERVAL_MS : IDLE_INTERVAL_MS;

    this.logger.info(
      {
        total_issues: allIssues.length,
        new_tasks: newTasks,
        submitted: submittedIssueNumbers,
        current: currentIssue,
        pending: this.dispatcher.getPendingCount(),
        duration_ms: Date.now() - scanStartedAt,
        next_interval_ms: nextDelayMs
      },
      "scan complete"
    );

    this.scheduleNext(nextDelayMs);
  }
}
