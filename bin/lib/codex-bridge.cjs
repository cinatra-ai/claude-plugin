"use strict";
// ---------------------------------------------------------------------------
// codex-bridge — the one sanctioned way to invoke codex for convergence.
//
// Codex MUST be driven via STDIN (`codex exec --skip-git-repo-check < prompt`);
// passing the prompt as an argv hangs. The verdict is CAPTURED to a file, never
// tail-piped (capture-not-tail integrity). Read-only / advisory. The
// dev-codex-pairing skill shells out to this helper so the discipline can't
// drift to a hanging argv invocation.
//
// W0 ships the command BUILDER + a guard that rejects argv-prompt misuse
// (pure + testable). The skill calls runCodex() at runtime.
// ---------------------------------------------------------------------------

const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const REASONING_EFFORT_CONFIG_KEY = "model_reasoning_effort";

// Approval policy is pinned under strict config so an ambient on-request policy
// cannot let an unattended advisory run escalate beyond its sandbox. The
// approval-setting flags below are the names accepted by codex-cli 0.162.1.
const PINNED_APPROVAL_POLICY = "never";

// The convergence run is also pinned to the `read-only` sandbox: it is
// **advisory** — codex reads the source and returns a verdict; it must NOT be
// able to WRITE to the worktree it is reviewing. `codex exec` defaults to
// `workspace-write` when `-s` is omitted, so the sandbox is pinned explicitly
// (the bare STDIN invocation this bridge replaced silently ran writable).
const PINNED_SANDBOX = "read-only";

const DEFAULTS_ERROR = "Use the installed Codex defaults without overriding the model, reasoning effort or profile.";
const DEFAULT_KEYS = new Set([
  "model", "profile", "profiles", "effort", "reasoning_effort", REASONING_EFFORT_CONFIG_KEY,
  "reasoningEffort", "modelReasoningEffort", "model_provider", "review_model",
]);
const DEFAULT_ENV = /^(?:CODEX|OPENAI)_(?:MODEL(?:_NAME)?|(?:MODEL_)?(?:REASONING_)?EFFORT|PROFILE)$/i;

function checkOptions(options) {
  if (Object.keys(options).some(key => DEFAULT_KEYS.has(key) || DEFAULT_ENV.test(key))
      || Object.keys(options.env || {}).some(key => DEFAULT_ENV.test(key))) {
    throw new Error(DEFAULTS_ERROR);
  }
}

const CONFIG_FLAGS = new Set(["-c", "--config"]);
const PINNED_CONFIG_KEYS = new Set(["approval_policy", "sandbox_mode"]);
const APPROVAL_FLAGS = new Set(["-a", "--ask-for-approval"]);
const SANDBOX_FLAGS = new Set(["-s", "--sandbox"]);
// Value-less flags that escalate away from the pinned read-only sandbox or drop
// the safety envelope — each incompatible with an advisory, read-only run:
//   --dangerously-bypass-approvals-and-sandbox / --yolo : no sandbox at all
//     (`--yolo` is the CLI's accepted alias for the long form).
//   --full-auto : the CLI's deprecated alias for `--sandbox workspace-write`
//     (writable) — it does not go through `-s`, so it needs its own entry.
//   --dangerously-bypass-hook-trust : runs untrusted lifecycle hooks — not a
//     sandbox-mode change, but untrusted hook commands defeat an advisory run.
const SANDBOX_ESCALATING_FLAGS = new Set([
  "--dangerously-bypass-approvals-and-sandbox",
  "--yolo",
  "--full-auto",
  "--dangerously-bypass-hook-trust",
]);

function assertNoPinnedOverride(extraArgs) {
  for (let i = 0; i < extraArgs.length; i++) {
    const a = extraArgs[i];
    if (/^-[mp]|^--(?:model|profile|effort|reasoning-effort|model-reasoning-effort|oss|local-provider)(?:=|$)/.test(a)
        || DEFAULT_ENV.test(a.replace(/^--env=/, "").split("=", 1)[0])) {
      throw new Error(DEFAULTS_ERROR);
    }
    // Config override: extract the `key=value` payload whether it is the next
    // token (`-c key=v`), `=`-joined (`--config=key=v`, `-c=key=v`), or attached
    // (`-ckey=v`), then check the key.
    let payload = null;
    if (CONFIG_FLAGS.has(a)) payload = extraArgs[i + 1];
    else if (a.startsWith("--config=")) payload = a.slice("--config=".length);
    else if (a.startsWith("-c=")) payload = a.slice("-c=".length);
    else if (/^-c.+/.test(a)) payload = a.slice(2);
    if (payload != null) {
      const key = String(payload).split("=", 1)[0].trim();
      if (key.split(".").some(part => DEFAULT_KEYS.has(part.trim().replace(/["']/g, "")) || DEFAULT_ENV.test(part.trim()))) {
        throw new Error(DEFAULTS_ERROR);
      }
      const value = String(payload).slice(String(payload).indexOf("=") + 1).trim();
      const restatesApprovalPin = key === "approval_policy"
        && [PINNED_APPROVAL_POLICY, `"${PINNED_APPROVAL_POLICY}"`, `'${PINNED_APPROVAL_POLICY}'`].includes(value);
      if (PINNED_CONFIG_KEYS.has(key) && !restatesApprovalPin) {
        throw new Error(`codex-bridge: '${key}' is pinned — extraArgs must not override it via -c/--config`);
      }
    }
    // Approval override: `-a x` / `--ask-for-approval x` /
    // `--ask-for-approval=x` / `-a=x` / `-ax`, plus automatic review. Reject
    // unconditionally: callers must not supply a competing policy path.
    if (
      APPROVAL_FLAGS.has(a)
      || a.startsWith("--ask-for-approval=")
      || /^-a.+/.test(a)
      || a === "--approve-for-me"
    ) {
      throw new Error("codex-bridge: the approval policy is pinned 'never' — extraArgs must not set or route approvals");
    }
    // Sandbox escalation via a value-less flag (bypass / --yolo / --full-auto /
    // bypass-hook-trust): reject unconditionally.
    if (SANDBOX_ESCALATING_FLAGS.has(a)) {
      throw new Error("codex-bridge: the sandbox is pinned read-only — extraArgs must not escalate or bypass it");
    }
    // Sandbox override: `-s x` / `--sandbox x` / `--sandbox=x` / `-s=x` / `-sx`.
    // A redundant `read-only` is allowed; any other value is an escalation.
    let sandbox = null;
    if (SANDBOX_FLAGS.has(a)) sandbox = extraArgs[i + 1];
    else if (a.startsWith("--sandbox=")) sandbox = a.slice("--sandbox=".length);
    else if (a.startsWith("-s=")) sandbox = a.slice("-s=".length);
    else if (/^-s.+/.test(a)) sandbox = a.slice(2);
    if (sandbox != null && String(sandbox).trim() !== PINNED_SANDBOX) {
      throw new Error(`codex-bridge: the sandbox is pinned '${PINNED_SANDBOX}' — extraArgs must not set -s/--sandbox to '${sandbox}'`);
    }
  }
}

// Only the safety settings are fixed. The prompt travels over stdin.
function buildCodexArgs(options = {}) {
  checkOptions(options);
  const supplied = "extraArgs" in options ? options.extraArgs : [];
  if (!Array.isArray(supplied)) throw new TypeError("extraArgs must be an array of strings");
  const extraArgs = [...supplied];
  for (const a of extraArgs) {
    if (typeof a !== "string") throw new Error("codex args must be strings");
  }
  assertNoPinnedOverride(extraArgs);
  return [
    "exec",
    "--strict-config",
    "--skip-git-repo-check",
    "-s", PINNED_SANDBOX,
    "-c", `approval_policy="${PINNED_APPROVAL_POLICY}"`,
    ...extraArgs,
  ];
}

// Default subprocess timeout: a stuck `codex` run must never hang the flow
// indefinitely. 15 minutes is generous for a convergence pass; callers can
// override via `timeoutMs`.
const DEFAULT_CODEX_TIMEOUT_MS = 15 * 60 * 1000;

// Consume each complete line once. After the optional banner only a divider is valid.
function afterOpeningDivider(stream) {
  let offset = 0;
  let sawBanner = false;
  while (offset < stream.length) {
    const newline = stream.indexOf("\n", offset);
    if (newline === -1) return null;
    const line = stream.slice(offset, newline).replace(/\r$/, "");
    offset = newline + 1;
    if (/^-{3,}[ \t]*$/.test(line)) return stream.slice(offset);
    if (sawBanner || line.includes("\r")) return null;
    if (/^[ \t]*$/.test(line) || /^WARN/i.test(line)) continue;
    if (line.startsWith("Reading prompt from stdin")) continue;
    if (!/^OpenAI Codex/i.test(line)) return null;
    sawBanner = true;
  }
  return null;
}

// Only stderr can identify the run. The verdict on stdout can quote a banner.
// Only read the opening block, even if the verdict reproduces a full banner.
function readRunHeader(stderr) {
  const body = afterOpeningDivider(stderr) ?? "";
  const end = /^-{3,}[ \t]*$/m.exec(body);
  const block = end ? body.slice(0, end.index) : "";
  return {
    model: /^[ \t]*model:(.*)$/mi.exec(block)?.[1].trim() || null,
    reasoningEffort: /^[ \t]*reasoning effort:(.*)$/mi.exec(block)?.[1].trim() || null,
  };
}

const CAPTURE_FIELDS = Object.freeze(["model", REASONING_EFFORT_CONFIG_KEY, "sandbox", "approval_policy", "cwd"]);
const CAPTURE_PREFIX = "[codex-bridge] codex exec ";

function formatCaptureHeader({ model, reasoningEffort, cwd }) {
  const values = {
    model,
    [REASONING_EFFORT_CONFIG_KEY]: reasoningEffort ?? null,
    sandbox: PINNED_SANDBOX,
    approval_policy: PINNED_APPROVAL_POLICY,
    cwd,
  };
  return CAPTURE_PREFIX + CAPTURE_FIELDS.map(key => `${key}=${values[key]}`).join(" ") + "\n\n";
}

// Read-only/advisory; failures are surfaced, not thrown, so the caller can
// decide. A timeout kills
// the process (SIGKILL) and is reported as timedOut:true (ok:false) so the
// caller never mistakes a hung run for a clean verdict.
//
// `cwd` is the WORKING DIRECTORY the round runs in — normally the checkout of
// the repository under review, so codex can grep the real source and form its
// own ground truth instead of judging the prompt. It is resolved to an absolute
// path and recorded in the capture header, because a verdict that does not say
// WHERE it ran cannot be shown to have inspected the same tree as the author
// (the same reason the model and effort are recorded). A cwd that does not
// exist, or is not a directory, is a HARD failure: silently falling back to the
// caller's directory would produce a verdict about the wrong tree.
function runCodex(options = {}) {
  const { prompt, outputFile, bin = "codex", timeoutMs = DEFAULT_CODEX_TIMEOUT_MS, cwd = process.cwd() } = options;
  if (typeof prompt !== "string" || prompt.length === 0) {
    throw new Error("runCodex: a non-empty prompt string is required (passed on STDIN)");
  }
  if (!outputFile) throw new Error("runCodex: outputFile is required (capture-not-tail)");
  if (typeof cwd !== "string" || cwd.length === 0) throw new Error("runCodex: cwd must be a non-empty path string");
  const resolvedCwd = path.resolve(cwd);
  let cwdStat;
  try {
    cwdStat = fs.statSync(resolvedCwd);
  } catch (err) {
    throw new Error(`runCodex: cwd '${resolvedCwd}' cannot be read (${err.code || err.message}) — a convergence round must run in the tree it reviews, never a fallback`);
  }
  if (!cwdStat.isDirectory()) throw new Error(`runCodex: cwd '${resolvedCwd}' is not a directory`);
  const args = buildCodexArgs(options);
  const res = spawnSync(bin, args, {
    env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !DEFAULT_ENV.test(key))),
    input: prompt,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: timeoutMs,
    killSignal: "SIGKILL",
    cwd: resolvedCwd,
  });
  const timedOut = res.error && res.error.code === "ETIMEDOUT";
  const { model, reasoningEffort } = readRunHeader(res.stderr || "");
  const header = formatCaptureHeader({ model, reasoningEffort, cwd: resolvedCwd });
  let combined = `${header}${res.stdout || ""}${res.stderr || ""}`;
  if (!model) combined += "\n[codex-bridge] Codex did not report a model in its header.\n";
  if (timedOut) {
    combined += `\n[codex-bridge] TIMEOUT after ${timeoutMs}ms — process killed (SIGKILL). Verdict is NOT trustworthy.\n`;
  }
  fs.writeFileSync(outputFile, combined);
  return {
    ok: res.status === 0 && !timedOut && model !== null,
    code: res.status,
    outputFile,
    timedOut: Boolean(timedOut),
    model,
    reasoningEffort,
    sandbox: PINNED_SANDBOX,
    approvalPolicy: PINNED_APPROVAL_POLICY,
    cwd: resolvedCwd,
  };
}

module.exports = {
  CAPTURE_FIELDS,
  CAPTURE_PREFIX,
  formatCaptureHeader,
  buildCodexArgs,
  readRunHeader,
  runCodex,
  REASONING_EFFORT_CONFIG_KEY,
  PINNED_APPROVAL_POLICY,
  PINNED_SANDBOX,
};
