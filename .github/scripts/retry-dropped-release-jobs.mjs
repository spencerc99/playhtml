// ABOUTME: Re-runs Extension Release jobs that GitHub never assigned a runner to (e.g. no free macOS runner).
// ABOUTME: Never re-runs a job that started, so a store that already took the version is not submitted to twice.

// Jobs that may be re-run alongside a dropped job. The finish job only
// checks outcomes and tags; tagging and announcing skip an existing tag.
export const SAFE_TO_RERUN = new Set(["Check stores, tag and announce"]);

const NOT_FINISHED_WELL = new Set([
  "failure",
  "cancelled",
  "timed_out",
  "startup_failure",
]);

export function neverStarted(job) {
  return (
    NOT_FINISHED_WELL.has(job.conclusion) &&
    !job.runner_name &&
    (job.steps?.length ?? 0) === 0
  );
}

// Decide whether the latest attempt of a release run should be re-run.
// `jobs` is the latest attempt of each job (`?filter=latest`).
export function planRetry({ run, jobs, maxAttempts }) {
  if (run.status !== "completed")
    return { retry: false, reason: "run is still going" };
  // A run a person cancelled ends as "cancelled" and is left alone; a job
  // GitHub could not find a runner for fails the run instead.
  if (run.conclusion !== "failure") {
    return { retry: false, reason: `run ended with ${run.conclusion}` };
  }
  if (run.run_attempt >= maxAttempts) {
    return {
      retry: false,
      reason: `run already has ${run.run_attempt} attempts`,
    };
  }
  const failed = jobs.filter((job) => NOT_FINISHED_WELL.has(job.conclusion));
  const dropped = failed.filter(neverStarted);
  if (dropped.length === 0) {
    return {
      retry: false,
      reason: "every failed job had a runner, so the failure needs a person",
    };
  }
  const ranAndFailed = failed.filter(
    (job) => !neverStarted(job) && !SAFE_TO_RERUN.has(job.name),
  );
  if (ranAndFailed.length > 0) {
    return {
      retry: false,
      reason: `jobs that ran also failed (${ranAndFailed.map((job) => job.name).join(", ")}); re-running could submit twice`,
    };
  }
  return {
    retry: true,
    reason: `no runner for: ${dropped.map((job) => job.name).join(", ")}`,
  };
}

async function main() {
  const { GH_TOKEN, REPO, RUN_ID } = process.env;
  const maxAttempts = Number(process.env.MAX_ATTEMPTS || 4);
  const gapSeconds = Number(process.env.RETRY_GAP_SECONDS || 300);
  const pollSeconds = Number(process.env.POLL_SECONDS || 60);
  if (!GH_TOKEN || !REPO || !RUN_ID)
    throw new Error("GH_TOKEN, REPO and RUN_ID are required.");

  const api = async (method, path) => {
    const response = await fetch(
      `https://api.github.com/repos/${REPO}${path}`,
      {
        method,
        headers: {
          Authorization: `Bearer ${GH_TOKEN}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
        },
      },
    );
    if (!response.ok) {
      throw new Error(
        `GitHub ${method} ${path} failed (${response.status}): ${await response.text()}`,
      );
    }
    return response.status === 201 || response.status === 204
      ? null
      : response.json();
  };
  const sleep = (seconds) =>
    new Promise((resolve) => setTimeout(resolve, seconds * 1000));

  for (;;) {
    let run = await api("GET", `/actions/runs/${RUN_ID}`);
    while (run.status !== "completed") {
      console.log(
        `Attempt ${run.run_attempt} is ${run.status}; checking again in ${pollSeconds}s.`,
      );
      await sleep(pollSeconds);
      run = await api("GET", `/actions/runs/${RUN_ID}`);
    }
    const { jobs } = await api(
      "GET",
      `/actions/runs/${RUN_ID}/jobs?filter=latest&per_page=100`,
    );
    const plan = planRetry({ run, jobs, maxAttempts });
    console.log(
      `Attempt ${run.run_attempt} ended ${run.conclusion}: ${plan.reason}.`,
    );
    if (!plan.retry) {
      if (run.conclusion === "failure") {
        console.log(
          `::warning::Not re-running the release automatically: ${plan.reason}.`,
        );
      }
      return;
    }
    console.log(`Waiting ${gapSeconds}s before re-running the dropped jobs.`);
    await sleep(gapSeconds);
    await api("POST", `/actions/runs/${RUN_ID}/rerun-failed-jobs`);
    console.log("Re-run requested.");
    await sleep(pollSeconds);
  }
}

if (process.argv[1] && new URL(import.meta.url).pathname === process.argv[1]) {
  await main();
}
