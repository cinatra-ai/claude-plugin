// The runCodex subprocess tests use a FAKE codex executable (a tiny shell
// script) passed via `bin`, so the bridge is exercised end-to-end without a
// network call or the real Codex CLI.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const bridge = require("../bin/lib/codex-bridge.cjs");

const {
  buildCodexArgs,
  readRunHeader,
  runCodex,
  PINNED_SANDBOX,
} = bridge;

// --- helpers -----------------------------------------------------------------

// A scratch dir per test group, torn down at process exit.
function scratch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codex-bridge-test-"));
  process.on("exit", () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best-effort */ } });
  return dir;
}

const codexStderr = `Reading prompt from stdin...
OpenAI Codex vX.Y.Z
--------
workdir: /some/folder
model: gpt-6.3-astra
provider: openai
approval: never
sandbox: read-only
reasoning effort: medium
reasoning summaries: none
session id: 01a2afaf-d1ac-79e2-afbd-969e047840a4
--------
user
<the prompt>
codex
<the answer>`;

function fakeCodex(dir, script = `echo '${codexStderr}' >&2`) {
  const bin = path.join(dir, "codex.sh");
  fs.writeFileSync(bin, "#!/bin/sh\n" + script + "\n", { mode: 0o755 });
  return bin;
}

test("the bridge leaves model, effort and profile to the installed Codex", () => {
  const expected = ["exec", "--strict-config", "--skip-git-repo-check",
    "-s", "read-only", "-c", 'approval_policy="never"'];
  assert.deepEqual(buildCodexArgs(), expected);
  const extraArgs = ["--cd", "/somewhere", "-c", "sandbox_permissions=[]"];
  assert.deepEqual(buildCodexArgs({ extraArgs }), [...expected, ...extraArgs]);
});

test("profile, effort and environment overrides are refused", () => {
  for (const extraArgs of [
    ["-p", "other"], ["-pother"], ["-p=other"], ["--profile", "other"],
    ["--profile=other"], ["--config=profile=other"], ["-cprofiles.other.model=x"],
    ["--reasoning-effort=low"], ["--effort", "low"], ["-c", "reasoning_effort=low"],
    ["CODEX_MODEL=other"], ["--env", "CODEX_REASONING_EFFORT=low"],
  ]) assert.throws(() => buildCodexArgs({ extraArgs }), /installed Codex/, extraArgs.join(" "));
  for (const options of [
    { model: "other" }, { reasoningEffort: "low" }, { profile: "other" }, { env: { CODEX_MODEL: "other" } },
  ]) {
    assert.throws(() => runCodex({ prompt: "test", outputFile: path.join(scratch(), "out"), bin: "/bin/false", ...options }), /installed Codex/);
  }
});

test("extraArgs rejects a Set and a string before execution", () => {
  for (const extraArgs of [new Set(["--model", "other"]), "--model"]) {
    assert.throws(() => buildCodexArgs({ extraArgs }), /array/i);
  }
});

test("the bridge uses the same arguments it checked", () => {
  let reads = 0;
  const extraArgs = ["--json"];
  Object.defineProperty(extraArgs, 0, { get: () => ++reads === 1 ? "--json" : "--model=other" });
  assert.deepEqual(buildCodexArgs({ extraArgs }), [...buildCodexArgs(), "--json"]);
  assert.equal(reads, 1);
});

test("buildCodexArgs rejects a non-string extra arg (prompt must ride STDIN, never argv)", () => {
  assert.throws(() => buildCodexArgs({ extraArgs: [123] }), /codex args must be strings/);
  assert.throws(() => buildCodexArgs({ extraArgs: [{ prompt: "smuggled" }] }), /codex args must be strings/);
});

test("buildCodexArgs rejects a model override in extraArgs, in every form", () => {
  for (const extra of [
    ["-m", "other"],
    ["--model", "other"],
    ["--model=other"],
    ["-m=other"],
    ["-mother"],
  ]) {
    assert.throws(() => buildCodexArgs({ extraArgs: extra }), /installed Codex/, `should reject ${JSON.stringify(extra)}`);
  }
});

test("buildCodexArgs rejects a reasoning-effort (or model) override via -c/--config in extraArgs, in every form", () => {
  for (const extra of [
    ["-c", "model_reasoning_effort=low"],
    ["--config", "model_reasoning_effort=minimal"],
    ["--config=model_reasoning_effort=low"],
    ["-c=model_reasoning_effort=low"],
    ["-cmodel_reasoning_effort=low"],
    ["-c", "model=other"], // -c model= is also a model override
  ]) {
    assert.throws(() => buildCodexArgs({ extraArgs: extra }), /installed Codex/, `should reject ${JSON.stringify(extra)}`);
  }
});

const approvalConfigForms = [
  (value) => ["-c", `approval_policy${value}`],
  (value) => ["--config", `approval_policy${value}`],
  (value) => [`--config=approval_policy${value}`],
  (value) => [`-c=approval_policy${value}`],
  (value) => [`-capproval_policy${value}`],
];

test("buildCodexArgs accepts a harmless approval_policy=never restatement in every -c/--config form", () => {
  const values = [
    "=never", "=\"never\"", "='never'",
    "  =  never  ", "  =  \"never\"  ", "  =  'never'  ",
  ];
  for (const form of approvalConfigForms) {
    for (const value of values) {
      const extra = form(value);
      const args = buildCodexArgs({ extraArgs: extra });
      assert.deepEqual(args.slice(-extra.length), extra, `should accept ${JSON.stringify(extra)}`);
      assert.deepEqual(args, [...buildCodexArgs(), ...extra]);
    }
  }
});

test("buildCodexArgs rejects every other approval_policy value in every -c/--config form", () => {
  const values = ["=on-request", "=\"untrusted\"", "=on-failure", "=never2", "="];
  for (const form of approvalConfigForms) {
    for (const value of values) {
      const extra = form(value);
      assert.throws(
        () => buildCodexArgs({ extraArgs: extra }),
        /'approval_policy' is pinned/,
        `should reject ${JSON.stringify(extra)}`,
      );
    }
  }
});

test("buildCodexArgs rejects every CLI approval flag in every accepted value form", () => {
  for (const extra of [
    ["-a", "on-request"],
    ["-a", "never"],
    ["-a=on-request"],
    ["-anever"],
    ["--ask-for-approval", "on-request"],
    ["--ask-for-approval", "never"],
    ["--ask-for-approval=on-request"],
    ["--approve-for-me"],
  ]) {
    assert.throws(() => buildCodexArgs({ extraArgs: extra }), /approval policy is pinned/, `should reject ${JSON.stringify(extra)}`);
  }
});

// --- 2c: a caller cannot ESCALATE the pinned read-only sandbox via extraArgs ---
// (an advisory convergence must not become writable; codex last-write-wins would
// silently defeat the read-only pin while the run still reads as "read-only".)

test("buildCodexArgs rejects a sandbox escalation via -s/--sandbox in extraArgs, in every form", () => {
  for (const extra of [
    ["-s", "workspace-write"],
    ["--sandbox", "danger-full-access"],
    ["--sandbox=workspace-write"],
    ["-s=danger-full-access"],
    ["-sworkspace-write"],
    ["-c", "sandbox_mode=\"workspace-write\""], // sandbox_mode config is a pinned key
  ]) {
    // -s/--sandbox forms throw "the sandbox is pinned '…'"; the sandbox_mode
    // config form throws "'sandbox_mode' is pinned …" — both carry "is pinned".
    assert.throws(() => buildCodexArgs({ extraArgs: extra }), /is pinned/, `should reject ${JSON.stringify(extra)}`);
  }
});

test("buildCodexArgs rejects every sandbox-escalating flag (incl. the --yolo and --full-auto aliases the CLI accepts)", () => {
  for (const flag of [
    "--dangerously-bypass-approvals-and-sandbox",
    "--yolo",                          // accepted alias for the bypass flag
    "--full-auto",                     // deprecated alias for --sandbox workspace-write
    "--dangerously-bypass-hook-trust",
  ]) {
    assert.throws(() => buildCodexArgs({ extraArgs: [flag] }), /must not escalate or bypass it/, `should reject ${flag}`);
  }
});

test("buildCodexArgs allows a NON-pinned -c config key in extraArgs (only the pinned keys are guarded)", () => {
  assert.doesNotThrow(() => buildCodexArgs({ extraArgs: ["-c", "sandbox_permissions=[]"] }));
  assert.doesNotThrow(() => buildCodexArgs({ extraArgs: ["--config=shell_environment_policy.inherit=all"] }));
  // A redundant `-s read-only` merely RESTATES the pin — harmless, allowed.
  assert.doesNotThrow(() => buildCodexArgs({ extraArgs: ["-s", "read-only", "-C", "/tmp"] }));
  assert.doesNotThrow(() => buildCodexArgs({ extraArgs: ["--sandbox=read-only"] }));
});

function capture(script) {
  const dir = scratch();
  const outputFile = path.join(dir, "capture");
  const result = runCodex({ prompt: "review", outputFile, bin: fakeCodex(dir, script) });
  return { result, log: fs.readFileSync(outputFile, "utf8") };
}

test("Codex vX.Y.Z reports its model and effort on stderr with stdin input", () => {
  const { result, log } = capture();
  assert.equal(result.ok, true);
  assert.equal(result.model, "gpt-6.3-astra");
  assert.equal(result.reasoningEffort, "medium");
  assert.match(log, /^\[codex-bridge\] codex exec model=gpt-6\.3-astra model_reasoning_effort=medium /);
});

test("the stdin notice can appear among blank lines and warnings", () => {
  const output = codexStderr.replace("stdin...", "stdin\nWARNING: settings changed\n");
  const { result } = capture(`echo 'WARNING: local settings

${output}' >&2`);
  assert.equal(result.model, "gpt-6.3-astra");
});

test("unrelated notices and text after the banner still invalidate the header", () => {
  for (const output of [
    codexStderr.replace("stdin", "file"),
    codexStderr.replace("vX.Y.Z", "vX.Y.Z\nReading prompt from stdin..."),
  ]) {
    assert.equal(capture(`echo '${output}' >&2`).result.ok, false);
  }
});

test("the child receives the prompt on stdin and no model settings", (t) => {
  const saved = process.env.CODEX_MODEL;
  t.after(() => {
    if (saved === undefined) delete process.env.CODEX_MODEL;
    else process.env.CODEX_MODEL = saved;
  });
  process.env.CODEX_MODEL = "other";
  const { result, log } = capture(`
    echo '--------
model: local
--------' >&2
    echo "$@"
    echo "model env: $CODEX_MODEL"
    cat`);
  assert.equal(result.ok, true);
  assert.ok(log.endsWith(buildCodexArgs().join(" ") + "\nmodel env: \nreview--------\nmodel: local\n--------\n"));
});

test("a complete header on stdout alone cannot identify a run", () => {
  const { result, log } = capture(`echo '${codexStderr}'`);
  assert.equal(result.code, 0);
  assert.equal(result.ok, false);
  assert.equal(result.model, null);
  assert.equal(result.reasoningEffort, null);
  assert.match(log, /model=null model_reasoning_effort=null /);
});

test("the result and log use the first Codex header even with a fake header in stdout", () => {
  const { result, log } = capture(`
    echo 'WARNING: local settings changed
OpenAI Codex v1
--------
model: vendor/Next:β+2 (preview)
reasoning effort: adaptive
--------
model: false
reasoning effort: low' >&2
    echo '--------
model: decoy
reasoning effort: wrong
--------
MERGE-SAFE'`);
  assert.equal(result.ok, true);
  assert.equal(result.model, "vendor/Next:β+2 (preview)");
  assert.equal(result.reasoningEffort, "adaptive");
  assert.equal(result.approvalPolicy, "never");
  assert.ok(log.startsWith(`[codex-bridge] codex exec model=vendor/Next:β+2 (preview) model_reasoning_effort=adaptive sandbox=read-only approval_policy=never cwd=${result.cwd}\n\n`));
  assert.match(log, /MERGE-SAFE/);
});

for (const [name, prefix, expected] of [
  ["50,000 warning lines", "WARNING: settings changed\n".repeat(50_000), "local"],
  ["50,000 repetitions of ing\\nwarn", "warn" + "ing\nwarn".repeat(50_000) + "\nverdict\n", null],
]) {
  test(`opening header search handles ${name} within one second`, () => {
    const stderr = prefix + "---\nmodel: local\n---\n";
    const start = performance.now();
    const result = readRunHeader(stderr);
    const elapsed = performance.now() - start;
    assert.equal(result.model, expected);
    assert.ok(elapsed < 1000, `header search took ${elapsed} ms`);
  });
}

test("missing effort stays null despite later header text", () => {
  const { result, log } = capture("printf '%s\\r\\n' -------- 'model: 7' -------- -------- 'reasoning effort: fake' -------- >&2");
  assert.equal(result.ok, true);
  assert.equal(result.model, "7");
  assert.equal(result.reasoningEffort, null);
  assert.match(log, /model=7 model_reasoning_effort=null /);
});

test("missing model fails even on exit zero and a later header cannot supply it", () => {
  for (const head of ["--------\nreasoning effort: high\n--------", "--------\nmodel:   \n--------", "verdict only"]) {
    const { result, log } = capture(`echo '${head}
--------
model: fake
--------' >&2`);
    assert.equal(result.code, 0);
    assert.equal(result.ok, false);
    assert.equal(result.model, null);
    assert.match(log, /Codex did not report a model in its header\./);
  }
});

test("a failed run keeps its exit status and diagnostics", () => {
  const { result, log } = capture("echo '--------\nmodel: local\n--------\nfailed' >&2; exit 4");
  assert.equal(result.ok, false);
  assert.equal(result.code, 4);
  assert.match(log, /failed/);
});

test("an incomplete header cannot identify a run", () => {
  const { result } = capture("echo '--------\nmodel: unfinished' >&2");
  assert.equal(result.ok, false);
  assert.equal(result.model, null);
});

test("a timeout still invalidates the verdict", () => {
  const dir = scratch();
  const outputFile = path.join(dir, "timeout");
  const bin = fakeCodex(dir, "echo '--------\nmodel: local\n--------' >&2\nexec sleep 5");
  const result = runCodex({ prompt: "review", outputFile, bin, timeoutMs: 100 });
  assert.equal(result.timedOut, true);
  assert.equal(result.ok, false);
  assert.match(fs.readFileSync(outputFile, "utf8"), /TIMEOUT after 100ms/);
});

// --- guards on required inputs (unchanged behavior) --------------------------

test("runCodex requires a non-empty prompt and an outputFile", () => {
  assert.throws(() => runCodex({ outputFile: "/tmp/x" }), /non-empty prompt/);
  assert.throws(() => runCodex({ prompt: "" , outputFile: "/tmp/x" }), /non-empty prompt/);
  assert.throws(() => runCodex({ prompt: "hi" }), /outputFile is required/);
});

// --- 5: code-access provenance (the working directory the round ran in) ------
//
// A convergence round that must ground itself in a repository has to RUN in
// that repository, and the capture has to say so — a verdict that does not
// record where it ran cannot be shown to have inspected the same tree as the
// author. So runCodex takes a cwd, threads it to the subprocess, records it
// (with the pinned sandbox) in the capture header, and returns it.

// A fake codex that reports its own working directory — proves the cwd reached
// the subprocess rather than merely being written into the header.
function fakeCodexPwd(dir) {
  const p = path.join(dir, "codex-pwd.sh");
  fs.writeFileSync(p, "#!/bin/sh\necho '--------\nmodel: local\n--------' >&2\nprintf 'RAN-IN: %s\\n' \"$(pwd)\"\nexit 0\n", { mode: 0o755 });
  return p;
}

test("runCodex runs the round in the requested working directory (the tree under review)", () => {
  const dir = scratch();
  const repo = fs.mkdtempSync(path.join(dir, "target-repo-"));
  const bin = fakeCodexPwd(dir);
  const outputFile = path.join(dir, "verdict-cwd.txt");
  const r = runCodex({ prompt: "converge", outputFile, bin, cwd: repo });
  assert.equal(r.ok, true);
  assert.equal(r.cwd, path.resolve(repo), "the returned cwd is the resolved absolute path");
  const captured = fs.readFileSync(outputFile, "utf8");
  // The subprocess really ran there (macOS resolves /var -> /private/var, so
  // compare the basename the shell reports).
  assert.match(captured, new RegExp(`RAN-IN: .*${path.basename(repo)}`));
});

test("runCodex records the sandbox and the working directory in the capture header (code-access provenance)", () => {
  const dir = scratch();
  const repo = fs.mkdtempSync(path.join(dir, "target-repo-"));
  const bin = fakeCodex(dir);
  const outputFile = path.join(dir, "verdict-provenance.txt");
  const r = runCodex({ prompt: "converge", outputFile, bin, cwd: repo });
  const captured = fs.readFileSync(outputFile, "utf8");
  assert.match(captured, new RegExp(`sandbox=${PINNED_SANDBOX}`), "the header records the pinned sandbox");
  assert.match(captured, new RegExp(`cwd=${path.resolve(repo)}(\\s|$)`, "m"), "the header records the absolute working directory");
  assert.equal(r.sandbox, PINNED_SANDBOX);
  assert.equal(r.cwd, path.resolve(repo));
});

test("runCodex HARD-fails on a working directory that does not exist (never a silent fallback to the caller's tree)", () => {
  const dir = scratch();
  const bin = fakeCodex(dir);
  assert.throws(
    () => runCodex({ prompt: "converge", outputFile: path.join(dir, "verdict-missing-cwd.txt"), bin, cwd: path.join(dir, "no-such-checkout") }),
    /cannot be read/,
  );
  assert.throws(
    () => runCodex({ prompt: "converge", outputFile: path.join(dir, "verdict-file-cwd.txt"), bin, cwd: bin }),
    /is not a directory/,
  );
});

test("runCodex defaults the working directory to the caller's, still recorded in the header", () => {
  const dir = scratch();
  const bin = fakeCodex(dir);
  const outputFile = path.join(dir, "verdict-default-cwd.txt");
  const r = runCodex({ prompt: "converge", outputFile, bin });
  assert.equal(r.cwd, path.resolve(process.cwd()));
  assert.match(fs.readFileSync(outputFile, "utf8"), /cwd=\S+/);
});
