import "dotenv/config";
import { GreenhouseClient } from "./greenhouse-client";
import { AppConfig, GreenhouseApplication, ProcessResult } from "./types";

function loadConfig(): AppConfig {
  const apiKey = process.env.GREENHOUSE_API_KEY;
  if (!apiKey) throw new Error("GREENHOUSE_API_KEY is required");

  const onBehalfOfUserId = Number(process.env.GREENHOUSE_ON_BEHALF_OF_USER_ID);
  if (!onBehalfOfUserId || isNaN(onBehalfOfUserId)) {
    throw new Error(
      "GREENHOUSE_ON_BEHALF_OF_USER_ID must be a valid numeric user ID"
    );
  }

  const rejectionReasonId = process.env.GREENHOUSE_REJECTION_REASON_ID
    ? Number(process.env.GREENHOUSE_REJECTION_REASON_ID)
    : null;

  let sinceDate: Date;
  if (process.env.SINCE_TIMESTAMP) {
    sinceDate = new Date(process.env.SINCE_TIMESTAMP);
    if (isNaN(sinceDate.getTime())) {
      throw new Error("SINCE_TIMESTAMP is not a valid ISO-8601 date");
    }
  } else {
    const lookbackHours = Number(process.env.LOOKBACK_HOURS ?? 24);
    sinceDate = new Date(Date.now() - lookbackHours * 60 * 60 * 1000);
  }

  const jobId = process.env.GREENHOUSE_JOB_ID
    ? Number(process.env.GREENHOUSE_JOB_ID)
    : null;

  return { apiKey, onBehalfOfUserId, rejectionReasonId, sinceDate, jobId };
}

function isWithinSixMonthWindow(
  priorApplicationDate: Date,
  newApplicationDate: Date
): boolean {
  const windowStart = new Date(newApplicationDate);
  windowStart.setMonth(windowStart.getMonth() - 6);

  return (
    priorApplicationDate >= windowStart &&
    priorApplicationDate < newApplicationDate
  );
}

async function processApplication(
  app: GreenhouseApplication,
  client: GreenhouseClient,
  config: AppConfig
): Promise<ProcessResult> {
  if (app.prospect) return { status: "skipped_no_job" };
  if (app.status !== "active") return { status: "skipped_no_job" };
  if (!app.jobs || app.jobs.length === 0) return { status: "skipped_no_job" };

  const jobId = app.jobs[0].id;
  const newAppDate = new Date(app.applied_at);

  let priorApplication: GreenhouseApplication | null = null;

  try {
    const candidateApps = await client.listAllApplications({
      candidate_id: app.candidate_id,
    });

    for (const candidateApp of candidateApps) {
      if (candidateApp.id === app.id) continue;
      if (!candidateApp.jobs.some((j) => j.id === jobId)) continue;
      const candidateAppDate = new Date(candidateApp.applied_at);
      if (isWithinSixMonthWindow(candidateAppDate, newAppDate)) {
        priorApplication = candidateApp;
        break;
      }
    }
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      status: "error",
      error: `Failed to fetch prior applications: ${message}`,
    };
  }

  if (!priorApplication) {
    return { status: "skipped_no_prior" };
  }

  const rejectionBody = config.rejectionReasonId
    ? { rejection_reason: { id: config.rejectionReasonId } }
    : {};

  try {
    await client.rejectApplication(app.id, rejectionBody);
    return {
      status: "rejected",
      priorApplicationId: priorApplication.id,
      jobId,
    };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      status: "error",
      error: `Failed to reject application ${app.id}: ${message}`,
    };
  }
}

async function main(): Promise<void> {
  const startedAt = new Date();
  console.log(
    `[${startedAt.toISOString()}] Starting Greenhouse repeat-application check`
  );

  let config: AppConfig;
  try {
    config = loadConfig();
  } catch (err) {
    console.error(
      `[config] Fatal: ${err instanceof Error ? err.message : err}`
    );
    process.exit(1);
  }

  console.log(
    `[config] Checking applications created after: ${config.sinceDate.toISOString()}`
  );
  if (config.jobId) {
    console.log(`[config] Scoped to job ID: ${config.jobId}`);
  } else {
    console.log(`[config] Running across all jobs`);
  }
  const client = new GreenhouseClient(config.apiKey, config.onBehalfOfUserId);

  let totalFetched = 0;
  let totalSkipped = 0;
  let totalRejected = 0;
  let totalErrors = 0;

  const pagesIterator = client.listApplicationsPages({
    created_after: config.sinceDate.toISOString(),
    per_page: 500,
    ...(config.jobId && { job_id: config.jobId }),
  });

  for await (const page of pagesIterator) {
    totalFetched += page.length;
    console.log(
      `[fetch] Processing page of ${page.length} applications (total so far: ${totalFetched})`
    );

    for (const app of page) {
      const jobName = app.jobs[0]?.name ?? "unknown job";
      const result = await processApplication(app, client, config);

      switch (result.status) {
        case "rejected":
          totalRejected++;
          console.log(
            `[rejected] Application ${app.id} | Candidate ${app.candidate_id} | ` +
              `Job "${jobName}" (${result.jobId}) | ` +
              `Prior application: ${result.priorApplicationId}`
          );
          break;
        case "skipped_no_prior":
          totalSkipped++;
          if (process.env.VERBOSE === "true") {
            console.log(
              `[skipped] Application ${app.id} — no prior application in window`
            );
          }
          break;
        case "skipped_no_job":
          totalSkipped++;
          break;
        case "error":
          totalErrors++;
          console.error(`[error] Application ${app.id}: ${result.error}`);
          break;
      }
    }
  }

  const completedAt = new Date();
  const durationSeconds = (
    (completedAt.getTime() - startedAt.getTime()) /
    1000
  ).toFixed(1);

  console.log(`\n[summary] Run complete in ${durationSeconds}s`);
  console.log(`[summary] Fetched:  ${totalFetched}`);
  console.log(`[summary] Rejected: ${totalRejected}`);
  console.log(`[summary] Skipped:  ${totalSkipped}`);
  console.log(`[summary] Errors:   ${totalErrors}`);

  if (totalErrors > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("[fatal]", err);
  process.exit(1);
});
