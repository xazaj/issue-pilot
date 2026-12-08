#!/usr/bin/env node
import { loadEnv, resolveWorkflowSource } from "./resolve.js";

loadEnv();

import { loadWorkflows } from "./config.js";
import { ClaudeExecutor } from "./claude-executor.js";
import { Dispatcher } from "./dispatcher.js";
import { GitHubClient } from "./github.js";
import { createLogger, createModuleLogger } from "./logger.js";
import { Reconciler } from "./reconciler.js";
import { Runner } from "./runner.js";

async function main() {
  const source = resolveWorkflowSource(process.argv[2]);
  const workflows = loadWorkflows(source);
  const baseConfig = workflows[0]!.config;

  const logger = createLogger(baseConfig.log_level);
  const log = createModuleLogger(logger, "index");

  log.info(
    {
      source,
      workflows: workflows.map((w) => ({
        name: w.name,
        trigger_label: w.config.ready_label,
        template_preview: w.template.slice(0, 200)
      }))
    },
    "workflows loaded"
  );

  const github = new GitHubClient({
    repoOwner: baseConfig.repo_owner,
    repoName: baseConfig.repo_name,
    assignee: baseConfig.assignee
  });

  const executor = new ClaudeExecutor({
    model: baseConfig.model,
    claudeCommand: baseConfig.claude_command !== "claude"
      ? baseConfig.claude_command
      : undefined
  });

  const runner = new Runner({
    githubClient: github,
    executor,
    logger
  });

  const dispatcher = new Dispatcher({
    logger,
    runTask: (issue, workflow) => runner.runTask(issue, workflow),
    terminateCurrentProcess: () => runner.terminateCurrentProcess(),
    getRunningTokens: () => runner.getRunningTokens()
  });

  const reconciler = new Reconciler({
    workflows,
    githubClient: github,
    dispatcher,
    logger
  });

  let shuttingDown = false;
  const shutdown = async (signal: NodeJS.Signals) => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    log.info({ signal }, "shutdown requested");

    try {
      await reconciler.stop();
      await dispatcher.shutdown();
      log.info("shutdown complete");
    } catch (error) {
      log.error({ err: error }, "shutdown failed");
    }
  };

  process.on("SIGINT", () => {
    void shutdown("SIGINT").finally(() => {
      process.exit(0);
    });
  });
  process.on("SIGTERM", () => {
    void shutdown("SIGTERM").finally(() => {
      process.exit(0);
    });
  });

  reconciler.start();
  log.info(
    {
      executor: executor.name,
      workflow_count: workflows.length,
      trigger_labels: workflows.map((w) => w.config.ready_label)
    },
    "issue-pilot started"
  );
}

try {
  await main();
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
