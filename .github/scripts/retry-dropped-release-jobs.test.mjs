import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { neverStarted, planRetry } from "./retry-dropped-release-jobs.mjs";

const run = (overrides = {}) => ({
  status: "completed",
  conclusion: "failure",
  run_attempt: 1,
  ...overrides,
});
const dropped = (name) => ({
  name,
  conclusion: "cancelled",
  runner_name: "",
  steps: [],
});
const ran = (name, conclusion) => ({
  name,
  conclusion,
  runner_name: "GitHub Actions 1",
  steps: [{ name: "Set up job", conclusion: "success" }],
});
const FINISH = "Check stores, tag and announce";
const SAFARI = "Build and submit to the Mac App Store";
const WEB = "Build and submit to Chrome, Edge and Firefox";

describe("neverStarted", () => {
  it("matches a job GitHub never gave a runner to", () => {
    assert.equal(neverStarted(dropped(SAFARI)), true);
  });

  it("does not match a job that started", () => {
    assert.equal(neverStarted(ran(SAFARI, "cancelled")), false);
    assert.equal(neverStarted(ran(SAFARI, "failure")), false);
  });
});

describe("planRetry", () => {
  it("re-runs a Safari job that never got a macOS runner", () => {
    const plan = planRetry({
      run: run(),
      jobs: [
        ran("guard", "success"),
        ran(WEB, "success"),
        dropped(SAFARI),
        ran(FINISH, "failure"),
      ],
      maxAttempts: 4,
    });
    assert.equal(plan.retry, true);
    assert.match(plan.reason, /Mac App Store/);
  });

  it("does not re-run when a store job ran and failed, so nothing is submitted twice", () => {
    const plan = planRetry({
      run: run(),
      jobs: [ran(WEB, "failure"), dropped(SAFARI), ran(FINISH, "failure")],
      maxAttempts: 4,
    });
    assert.equal(plan.retry, false);
  });

  it("does not re-run a release whose failures all had a runner", () => {
    const plan = planRetry({
      run: run(),
      jobs: [
        ran(WEB, "success"),
        ran(SAFARI, "success"),
        ran(FINISH, "failure"),
      ],
      maxAttempts: 4,
    });
    assert.equal(plan.retry, false);
  });

  it("leaves a run a person cancelled alone", () => {
    const plan = planRetry({
      run: run({ conclusion: "cancelled" }),
      jobs: [dropped(SAFARI)],
      maxAttempts: 4,
    });
    assert.equal(plan.retry, false);
  });

  it("stops at the attempt cap", () => {
    const plan = planRetry({
      run: run({ run_attempt: 4 }),
      jobs: [dropped(SAFARI)],
      maxAttempts: 4,
    });
    assert.equal(plan.retry, false);
  });

  it("waits for a run that is still going", () => {
    const plan = planRetry({
      run: run({ status: "in_progress", conclusion: null }),
      jobs: [],
      maxAttempts: 4,
    });
    assert.equal(plan.retry, false);
  });
});

describe("extension release job layout", () => {
  const workflow = readFileSync(
    fileURLToPath(
      new URL("../workflows/extension-release.yml", import.meta.url),
    ),
    "utf8",
  );
  const job = (id) => {
    const start = workflow.indexOf(`\n  ${id}:\n`);
    assert.notEqual(start, -1, `${id} job exists`);
    const next = workflow.slice(start + 1).search(/\n  [a-z-]+:\n/);
    return next === -1
      ? workflow.slice(start)
      : workflow.slice(start, start + 1 + next);
  };

  it("submits Chrome, Edge and Firefox on Linux without waiting for the Mac job", () => {
    const web = job("web-stores");
    assert.match(web, /runs-on: ubuntu-latest/);
    assert.match(web, /needs: \[guard, safari-preflight\]/);
    assert.doesNotMatch(web, /needs:.*\bsafari\b(?!-)/);
  });

  it("only uses a macOS runner for Safari", () => {
    assert.equal(workflow.match(/runs-on: macos/g)?.length, 1);
    assert.match(job("safari"), /runs-on: macos-26/);
  });

  it("lets a cancelled run stop its store jobs and submissions", () => {
    for (const id of ["web-stores", "safari"]) {
      const body = job(id);
      assert.doesNotMatch(body, /always\(\)\s*&&/, `${id} has no always() conditions`);
      assert.match(body, /!cancelled\(\)/);
    }
  });

  it("names the finish job the retry script may re-run", () => {
    assert.match(job("finish"), new RegExp(`name: ${FINISH}`));
    assert.match(job("safari"), new RegExp(`name: ${SAFARI}`));
  });
});
