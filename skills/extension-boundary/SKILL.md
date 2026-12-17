---
name: extension-boundary
user-invocable: false
description: "Enforce the extension<->core BOUNDARY for cinatra extensions: every rule stated with its enforcing CI gate (repo-relative path in cinatra-ai/cinatra) and what failing looks like. Activates for: 'extension core boundary', 'extension import ban', 'host-peer value import', 'requestedHostPorts grant', 'coupling baseline pinned empty', 'lock equality gate', 'sdk abi byte pin', 'run the extension kind gate', 'can core reference my extension', 'serverEntry import graph', 'artifact renderer boundary', 'cinatra.artifact.ui ports', 'generated artifact renderers map', 'core treats type identity as opaque'. Host capability ONLY via register(ctx) ports and call-time host services — never @/ imports, never another extension, SDK peers optional-peer-only and type-only over the serverEntry graph; core never imports or even NAMES an extension (generator output is the sole byte-pinned surface — including the GENERATED_ARTIFACT_RENDERERS map; all four coupling baselines are pinned EMPTY); an artifact extension ships its type's VIEW through the port-less cinatra.artifact.ui block (v1 renderers request no host ports; core treats type identity as opaque); cinatra.extensions == cinatra.systemExtensions == cinatra-required-extensions.lock.json; reproduce locally with the shared conformance check (node <core>/scripts/extensions/conformance-gate.mjs --package . --sdk-root <core>) plus npm pack --dry-run."
argument-hint: "[imports | core-coupling | locks | sdk-fence | artifact-renderer | reproduce]"
allowed-tools:
  - Read
  - Bash
triggers:
  - "extension core boundary"
  - "extension import ban"
  - "host-peer value import"
  - "requestedhostports grant"
  - "coupling baseline pinned empty"
  - "lock equality gate"
  - "sdk abi byte pin"
  - "run the extension kind gate"
  - "can core reference my extension"
  - "serverentry import graph"
  - "artifact renderer boundary"
  - "cinatra.artifact.ui ports"
  - "generated artifact renderers map"
antiTriggers:
  - "claude code plugin"
  - "browser extension"
  - "chat assistant skill"
  - "court"
  - "pdf"
---

<objective>
Hold the extension<->core boundary from the extension author's side: reach host
capability only through register(ctx) ports and call-time host services, keep
the SDK type-only over the serverEntry graph, and never ask core to reference
your package — core-side coupling gates are pinned empty and reject any edge.
Every rule names its enforcing gate in cinatra-ai/cinatra, what failing looks
like, and the local commands that reproduce the gates before you push.
</objective>

# Workflow: extension-boundary

> Doctrine body for the `extension-boundary` skill. Rules are gate-enforced
> invariants — cite the gate, not vibes. On any conflict an old copy of a check or
> older prose loses to current cinatra-ai/cinatra origin/main (SOURCE PRECEDENCE).

## Purpose

The extension<->core boundary is a fence of fail-closed CI gates with EMPTY
baselines on both sides. This skill states the rules for authors: what your
package may touch, what core will never do for you, how the declared/locked
universe is pinned, and how to reproduce each gate locally. Narrative reference:
`scripts/audit/extension-coupling-gates.md` in cinatra-ai/cinatra.

## Extension -> core: how an extension may touch the host

- **Host capability comes ONLY through `register(ctx)` ports and per-concern host
  services resolved at call time.** Ports are grant-gated by
  `cinatra.requestedHostPorts` in package.json#cinatra; an ungranted port access
  fail-louds at runtime naming the missing declaration. Never reach around the
  ctx object for host state.
- **Never import host internals via the `@/` alias, and never statically import
  another extension.** Gate: `scripts/audit/extension-import-ban.mjs`
  (run `--strict-sdk-only` in build-image CI). PINNED EMPTY (cinatra#172): any
  hostInternal, crossExtension, or sdkOnly edge fails immediately;
  `--write-baseline` refuses non-empty output; the strict-SDK allowlist is empty
  and stale entries hard-fail. Failing looks like: the gate exits non-zero
  listing each offending import edge by file and specifier.
- **First-party dependencies are ONLY `@cinatra-ai/sdk-extensions` and
  `@cinatra-ai/sdk-ui`, and ONLY as optional peerDependencies**
  (`peerDependenciesMeta.<name>.optional: true`). Any first-party package leaking
  into dependencies, devDependencies, or optionalDependencies fails the standalone
  repo CI classifier and the shared conformance check. Failing looks like: exit code 2 from the
  repo build job before install even runs.
- **Host-peer VALUE-import ban over the serverEntry static import graph.** Every
  import of `@cinatra-ai/sdk-extensions`, `@cinatra-ai/sdk-ui`, or
  `@cinatra-ai/mcp-client` reachable from `cinatra.serverEntry` must be type-only;
  values arrive through the injected ctx. The classifier is FAIL-CLOSED: inline
  type specifiers (`import { type X, Y }`) and bare side-effect imports both count
  as value edges — only full `import type` statements are safe. Gate:
  `scripts/audit/host-peer-value-import-ban.mjs`. Failing looks like: the gate
  lists the value edge in CI; at runtime the same edge is ERR_MODULE_NOT_FOUND or
  a double-loaded SDK under the prod file:// loader.
- **serverEntry preflight.** `cinatra.serverEntry` must be a relative path that
  resolves to an existing file in the package. Enforced by the shared
  conformance check's common rules. Failing looks like: gate exit 1 naming
  the unresolvable entry among the findings it reports.
- **README contract.** Exactly one H1; the only H2 sections allowed are
  "Works with" and "Capabilities"; Capabilities is REQUIRED with at least 2
  bullets; sections are bullets-only; total size 250-2500 bytes. Gate:
  `scripts/audit/extension-readme-gate.mjs` via its own dedicated workflow (the
  main build workflow path-ignores markdown). Failing looks like: the README
  gate red on a docs-only change the build workflow never saw.
- **License: Apache-2.0 for the first-party `@cinatra-ai` scope.** Gate:
  `scripts/audit/extension-license-gate.mjs`. Failing looks like: any other
  `license` value fails (a GPL-derived port is the sole exception class).
- **Connector access-config gates.** `cinatra/config.json` is MANDATORY for
  kind=connector — an absent file HARD-FAILS at both submit and install
  (cinatra#955). The `cinatra.visibility` key is DELETED for connectors: its
  presence with ANY value is a validation error; declare scope in
  `cinatra/config.json` only (older copies of the removed kind gate still accept
  `visibility` — the current core rule wins). Gates:
  `scripts/audit/connector-access-config-gate.mjs` and
  `scripts/audit/connector-access-policy-write-gate.mjs`. Failing looks like:
  rejection naming the missing config file or the forbidden key.

## Artifact-renderer channel (extension-shipped UI, cinatra#1620)

- **An artifact extension may ship its type's VIEW — through data, not a host
  edge.** The versioned `cinatra.artifact.ui` block declares `detail`/`preview`
  renderers (RSC components). Core owns dispatch, the shell, and the never-blank
  floor; the extension owns its type's view. This does NOT relax the boundary:
  a **v1 renderer requests NO host ports** — it renders only from a host-supplied,
  already-access-checked, **serializable** props snapshot (canonical shape
  `src/lib/artifacts/artifact-renderer-props.ts`); no ctx, no DB handle, no
  server-action closure crosses. Any extra key on a renderer (a `ports` request)
  is rejected by the leaf schema `.strict()`.
- **Renderers are wired through the GENERATED map, not a core reference.** The
  build-known renderers resolve through `src/lib/generated/artifact-renderers.ts`
  (the `GENERATED_ARTIFACT_RENDERERS` literal-import map — the same
  generated-maps-only surface the connector setup pages use), regenerated and
  byte-pinned by `node scripts/extensions/generate-extension-manifest.mjs --check`.
  A runtime-installed claimant not yet in the build renders generically with
  "requires rebuild" — never a hand-written core import of your package.
- **The `ui` block is gate-validated fail-closed at publish.** The extension-repo
  conformance gate (`scripts/extensions/conformance-gate.mjs`, `checkArtifactUi`)
  asserts `abiVersion == 1`, `sdkAbiRange` equals the GENERATED value, a non-empty
  `renderers` map over the closed `{detail, preview}` enum (reserved
  `listRow`/`card`/`inline` rejected), each `entry` contained + resolvable +
  inside `files`, `propsApiVersion` an integer ≥ 1, and NO extra key. At boot the
  same block degrades-with-diagnostic (never dropping the type's registration or
  claims). Reproduce with the shared conformance check (see Local reproduction).
- **`registryItems` is the OTHER sanctioned presentational surface (cinatra#1623,
  S5) — consumer-executed source, not a host edge.** The same versioned block may
  also declare `cinatra.artifact.ui.registryItems` (`{name, entry, type,
  description}`) — presentational shadcn components the extension PUBLISHES to the
  shared registry. Like a renderer this does NOT relax the boundary and is NOT
  host-executed: a registry item is source COPIED by `shadcn add` into a
  consumer's tree, so it may import ONLY public npm packages + other registry
  items — never a host internal (`@/…`), an auth context, or a data-fetch. Its
  `.strict()` shape carries no dependency declaration (npm + registry deps are
  extracted from the item SOURCE by the publish pipeline). The author-facing
  contract — the `@<namespace>/<slug>-<component>` identity, digest-pinned serving,
  tombstoning — belongs to the `registry-authoring` skill.

## Core treats type identity as OPAQUE (the boundary predicate)

Core must never key type-specific presentation off a concrete type id or
representation form. The violation predicate (epic cinatra#1620 boundary gates,
S6): any production-core dependency / lookup / import / transform keyed by a
concrete type id or representation form for type-specific presentation. Core
resolves renderers through the generated map + the org-scoped arbitration
registries (`src/app/artifacts/[id]/renderer-resolution.ts`) using EFFECTIVE
IDENTITY, treating the id as opaque; the type's view lives in the type's own
extension. Do not open (or request) a core change that special-cases your type
id — ship the view in your `cinatra.artifact.ui` block instead.

## Core -> extension: why you never ask core to reference you

Never open (or request) a core PR that names your package. All four coupling
baselines — extension-import-ban, core-extension-import-ban,
core-extension-instance-coupling-ban, discovery-dispatcher-bypass-ban — are
PINNED EMPTY: any edge fails; a non-empty committed baseline is ITSELF a failure.

- **Core never imports an extension package.** Gate:
  `scripts/audit/core-extension-import-ban.mjs`, baseline pinned empty with a
  tamper check. Failing looks like: immediate red on the first core->extension
  import edge.
- **Core never even NAMES an extension** — no string, JSX, prompt, metadata, or
  path literal of an extension package name or `extensions/<scope>/<name>` path
  anywhere in `src/` or `packages/`. Gate:
  `scripts/audit/core-extension-instance-coupling-ban.mjs` (frozen scanner-epoch
  tamper check). The generator-emitted static maps are the SOLE sanctioned
  surface, byte-pinned by `node scripts/extensions/generate-extension-manifest.mjs
  --check`, which fails closed on any byte drift, missing file, or catalog-parity
  break. Failing looks like: the ban naming the literal, or the check reporting
  drift against regenerated output.
- **Identity-surface guard.** Core route allowlists use the generated
  public-paths constant, never a concrete extension name; host `src/` imports SDK
  capability-id constants, never re-declares them. Gate:
  `scripts/audit/identity-coupling-gate.mjs` (stateless — every finding fails).
- **Discovery-dispatcher bypass ban.** Direct native-reader references outside the
  in-gate sanctioned-readers allowlist fail. Gate:
  `scripts/audit/discovery-dispatcher-bypass-ban.mjs`.

## Declaration/lock layer: the pinned universe

- **The equality gate:** `cinatra.extensions == cinatra.systemExtensions ==
  cinatra-required-extensions.lock.json` (exact key names — there is no
  `requiredExtensions` key), enforced ON TOP of a live code-derived
  bootable-coverage check. Gate:
  `scripts/audit/required-extensions-cover-host-imports.mjs`. Failing looks like:
  a bootable package missing from `cinatra.extensions` or the lock; "stale lock" /
  "regenerate the lock" drift in either direction; either list not a subset of the
  other. Growing the bootable set is an owner-ruling change editing BOTH lists in
  ONE reviewed PR — never grow one side alone.
- **Two locks, two regimes.** The dev lock (`cinatra-dev-extensions.lock.json`,
  entries `{packageName, repo, resolvedSha}`) is auto-bumped by ONE rolling PR —
  never manually relocked; a hand relock fights the bump and lands a phantom pin.
  The required lock (`cinatra-required-extensions.lock.json`) adds
  `packageVersion` + `treeSha256` per entry and moves ONLY by deliberate human
  bump.
- **Pinned clone-back, fail-closed.** CI clones every companion extension repo
  back DETACHED at the lock SHA (`scripts/ci/sync-dev-extensions.mjs --pinned`)
  before install; an empty or under-populated tree exits non-zero so the
  boundary gates can never pass vacuously against an empty tree.
- **Seed the transitive required-closure BEFORE any boot verification** — a
  missing closure member crashes boot, and a boot proof taken without the closure
  seeded proves nothing.

## SDK surface fence

- **The SDK ABI version is byte-pinned three ways** — identical across
  `packages/sdk-extensions/src/register.ts`, the SDK package.json ABI field, and
  the SDK README (read the current number from `register.ts`; never hardcode it
  in guidance). Gate: `.github/workflows/sdk-abi-doc-gate.yml`. Failing looks
  like: any one of the three files drifting a single byte from the others.
- **The public SDK root must not VALUE-export host capability-id constants** —
  they live behind the host-only `./internal` subpath; the pattern match is
  fail-closed. Gate: `scripts/audit/sdk-public-surface-ban.mjs` (runs inside the
  ABI doc gate workflow).
- **No npm publish from core at all.** The publish allowlist is INTENTIONALLY
  EMPTY (`scripts/audit/package-publish-allowlist.mjs`) and no workflow or
  composite action in the monorepo may execute a publish command
  (`scripts/audit/verdaccio-publish-ban.mjs`). The marketplace proxy is the ONLY
  publish path, driven from the extension's own repo. Release doctrine: a pushed
  tag equal to `v<package.json.version>` — or, on newer workflow generations, the
  published GitHub Release carrying it — IS the publish trigger (marketplace
  submit) — NEVER push such a tag, create or publish a GitHub Release, or publish
  autonomously; report release-readiness only; the release act needs explicit
  owner/maintainer approval.

## Local reproduction (the author's loop)

- **Run the shared conformance check:** `node <core>/scripts/extensions/conformance-gate.mjs --package . --sdk-root <core>` (`<core>` is a checkout of `cinatra-ai/cinatra`; extension CI runs the same check through its `.github/workflows/extension-conformance-gate.yml`) for the extension repo. Use a current
  checkout — on any conflict the current cinatra-ai/cinatra origin/main rules win
  (SOURCE PRECEDENCE).
- **Run `npm pack --dry-run`:** the `files` packlist is the tarball boundary —
  what pack emits is exactly what the marketplace and installers ever see.
- **Read the narrative doc** `scripts/audit/extension-coupling-gates.md` in
  cinatra-ai/cinatra when a gate message is not self-explanatory.

## Boundaries (what this skill defers)

- Extension LIFECYCLE (scaffold, author, verify, release-readiness) belongs to
  `extension-authoring`.
- Per-kind payload rules belong to the specialists: `connector-authoring`,
  `agent-authoring`, `artifact-authoring`, `skill-extension-authoring`.
- Lock choreography operational steps (companion merges, pins riding the same
  core PR, closure seeding mechanics) belong to `extension-conventions` — this
  skill states only the invariants the gates enforce.

## Steps (operational)

1. If your change needs core to import or name your package, STOP — the
   pinned-empty gates reject it; the generated manifest is the sole surface.
2. Route every host capability through `register(ctx)` ports declared in
   `cinatra.requestedHostPorts` and per-concern host services resolved at call
   time; remove any `@/` or cross-extension import.
3. Make SDK imports type-only over the serverEntry graph (only full
   `import type` statements are safe); keep `@cinatra-ai/sdk-extensions` +
   `sdk-ui` as optional peerDependencies only.
4. Verify `cinatra.serverEntry` is a relative path to an existing file; bring the
   README into the one-H1 / Works-with + Capabilities / 250-2500-byte contract;
   set license Apache-2.0. For a connector: ship a valid `cinatra/config.json`
   and delete any `cinatra.visibility` key.
5. Reproduce locally: the shared conformance check and `npm pack --dry-run`; fix until both are clean.
6. If the change touches the bootable set: edit `cinatra.extensions` AND
   `cinatra.systemExtensions` AND the required lock together, in one reviewed PR,
   under an owner ruling — never one list alone, never a manual dev-lock relock.
7. Before any boot verification, seed the transitive required-closure; only then
   trust a boot proof.
8. Report gate results by name (which gate, which rule, green or the exact
   failure line) — never claim "boundary is fine" without having run the gates.
