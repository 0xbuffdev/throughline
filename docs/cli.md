# Offline authoring and validation CLI (TL-U10)

The first-party `thl` binary is a **Node.js 24+** build tool. It
validates and materializes schema-2 models, without calling an AI provider,
running Markdown/MDX as code, importing React or accessing the network.
The candidate CLI is currently unreleased source. Use it only from a
reviewed checkout or after its package version has been published.

## Commands

~~~sh
# Validate one strict VisualArtifact JSON file and its replay semantics:
thl validate artifacts/counter.json

# Record a prose fence's source digest and artifact digest:
thl materialize \
  --document content/docs/counter.mdx \
  --ordinal 0 \
  --artifact artifacts/counter.json \
  --manifest throughline/manifest.json

# Check direct-JSON and reviewed-prose fences in a document or directory:
thl check content/docs --manifest throughline/manifest.json
# Direct-JSON-only content needs no --manifest:
thl check content/docs/inline-only.mdx
~~~

Use `--root /trusted/repository` with any command to select an
explicit trusted repository root. If omitted, the CLI's current working
directory is the root. **All document, artifact and manifest paths are
repository-relative POSIX paths**: no absolute paths, traversal, empty
segments, percent-encoded aliases or backslashes. The directory target
`.` means the root itself.

### What materialize does

The CLI locates the requested prose `thl` Markdown/MDX code node by
its zero-based ordinal, **counting only `thl` code nodes** in the
document. It normalizes the code-node body from CRLF/CR to LF without
trimming other content, then computes:

- `intentSha256`: SHA-256 over UTF-8 bytes of that exact normalized body.
- `artifactSha256`: SHA-256 over canonical validated and fully compiled
  schema-2 artifact JSON (independent of source JSON formatting).

The operation creates or replaces one ordered, duplicate-free version-1
manifest entry with `"review": "unreviewed"` **every time**. Even
re-materializing an unchanged, previously reviewed model resets review.
It can never generate an approved entry, edit the authored document or
silently invoke a provider.

Example generated manifest:

~~~json
{
  "version": 1,
  "entries": [
    {
      "document": "content/docs/counter.mdx",
      "ordinal": 0,
      "intentSha256": "<64 lowercase hex>",
      "artifactPath": "artifacts/counter.json",
      "artifactSha256": "<64 lowercase hex>",
      "review": "unreviewed"
    }
  ]
}
~~~

### Separate human approval

A maintainer must compare the actual model to its prompt, verify facts,
scope and provenance, and review the JSON artifact, hash and intended
document. **Only then**, in a distinct source-control change, set
`review` from `unreviewed` to `reviewed` and submit the manifest
for peer review. There is deliberately **no `thl approve` command**.

The published-build `thl check` refuses unreviewed entries, stale
source digests, altered artifact digests, unsupported manifest shapes,
duplicate locators and unsafe paths. Direct strict JSON fences require
no sidecar, review entry or provider. An opening brace selects JSON
unconditionally; malformed JSON cannot silently become prose.

### What check does

The CLI walks `.md` and `.mdx` files in deterministic path order,
parses a **non-evaluating CommonMark/MDX syntax tree** (Remark with
MDX syntax enabled for `.mdx` documents, case-insensitively), then validates each actual
`thl` code node in depth-first order. This includes fences under nested
list items, blockquotes and JSX containers. Strings resembling `~~~thl`
inside HTML comments, JavaScript code, MDX expressions or JSX attributes
are not code nodes and never acquire ordinals. Unrelated JavaScript,
math and Mermaid remain ordinary Markdown. Unqualified fences alone are accepted; domain
metadata such as `thl flow` fails. Each success reports its document,
one-based source line and column and zero-based `thl` ordinal;
the final summary reports documents and validated blocks.

The check command fails closed with a nonzero exit for invalid, missing
or unreviewed materializations, invalid JSON, model semantics, unsafe
filesystem paths and IO errors. It emits stable `THL_*` error codes
(e.g. `THL_UNREVIEWED`, `THL_DIGEST`, `THL_PATH`,
`THL_ARTIFACT_SYNTAX`, `THL_ARTIFACT_REFERENCE`,
`THL_ARTIFACT_CONFLICT`, `THL_ARTIFACT_LIMIT`).
The origin/line/ordinal appear when genuinely known; the checker does
not print private host loader exception details.

### Host filesystem security

Node reads are scoped to a real trusted content root, use bounded UTF-8
decoding, disallow symbolic-link traversal in both directories and
files, reject unsafe relative locators and write manifests via
exclusive temporary files and atomic rename. The host configuration
defines the root; Markdown cannot choose it or a loader callback.

The host must control the root and its ancestors and exclude concurrent
untrusted writers (including rename, mount and symlink changes) during a
build or materialization. Portable Node pathname APIs are not a race-proof
filesystem sandbox. The implementation checks root and path identities,
regular-file status before and after open, and rechecks observed path
identities before reading/returning and before writing/renaming. Reads
request at most the remaining byte budget plus one overflow byte; the
public read limit may be lowered but cannot exceed 4 MiB. On detected
replacement it rejects the operation. Outside the supported stable-root
model, an ancestor swap between the last check and pathname-based exclusive
open can create an empty temporary file in another directory before the
next check detects the change. Cleanup deliberately avoids unlinking
through an observably changed path, so that file may remain outside the
original tree. These checks do not prevent every external filesystem
mutation or race. Use an isolated trusted checkout or OS sandbox for
adversarial local writers.

Both CLI check and Remark enforce document-scoped limits: 100,000 AST
nodes, depth 128 (root depth zero), 10,000 code nodes, 4 MiB cumulative
`thl` body UTF-8 bytes and 32 MiB cumulative canonical resolved artifact
bytes (including repeated materializations). The CLI additionally caps raw
Markdown input at 4 MiB. These are host work/output limits, not a heap or
CPU SLA. Remark snapshots and indexes a sidecar lazily on first prose
resolution in each document, after successful source classification and validation; mutable host input is revalidated for the
next document. No partial AST replacement occurs on failure.

The separate Node entry point makes the same boundary available for
real Remark/MDX hosts:

~~~ts
import { createNodeThroughlineHost } from "@0xbuff/throughline/node";
import { remarkThroughline } from "@0xbuff/throughline/remark";

const host = createNodeThroughlineHost({
  root: "/absolute/trusted/repository",
  manifestPath: "throughline/manifest.json",
});
const throughlinePlugin = [remarkThroughline, { mode: "mdx", ...host }];
~~~

For documents containing only inline schema-2 JSON, omit
`manifestPath` and use the same host. The host's real VFile paths
are mapped to reviewed repository-relative document locators. The
Remark adapter still consumes actual mdast nodes and emits only inert
literal `artifactJson` for the separately registered React component.

See [framework integrations](framework-integrations.md),
[semantic model](schema-v2.md) and the
[reference truth suite](../src/__tests__/examples.test.ts).

## Checking the schema 3 candidate from source

The development CLI builds outside the package distribution. The installed
`thl` command still uses the schema 2 workflow above. From a checkout with
the frozen dependencies installed, run the following commands with Node 24+.

~~~sh
node scripts/build-semantic-cli.mjs
cli=node_modules/.cache/throughline-semantic/thl.mjs
node "$cli" validate models/lesson.json
node "$cli" materialize --document docs/lesson.mdx --ordinal 0 \
  --artifact models/lesson.json --manifest review.json
node "$cli" check docs --manifest review.json
~~~

`validate` and inline JSON fences accept a bare schema 3 artifact or a
plan-free version 2 envelope. For prose, `--artifact` must name an envelope
containing `documentVersion: 2`, the schema 3 `artifact` and its canonical
`artifactSha256`. Plans, comparisons and earlier schemas are rejected.

`materialize` updates one version 2 manifest entry. It records the source
locator, `intentSha256`, `documentPath`, `documentSha256` and
`artifactSha256`. The document digest covers the whole canonical envelope.
Only the selected entry returns to `unreviewed`. Review the prose and the
model in a separate change before marking the entry `reviewed`. Until
every entry is reviewed, the last command above exits with an error.

A failed check prints no success lines, even when earlier files passed.
Each input file is limited to 4 MiB. Within one Markdown document, the
combined resolved input and the combined canonical output each have a
32 MiB limit. Repeated references count each time.

The internal [Remark adapter](../src/remark/semantic.ts) uses the same
reviewed manifest and limits. In validation mode it leaves the tree alone.
In MDX mode it prepares literal `artifactJson` attributes and replaces the
fences only after every block passes. It does not register a component.
This path is for source tests until the player accepts schema 3.

## Test the schema 3 package from source

Run `pnpm audit:semantic` after installing the frozen dependencies. This
builds a private test archive and installs it in a temporary directory
outside the repository. The audit uses npm to install the Markdown
parsers. Running the compiler and CLI after installation is offline.
The test archive omits React and styles. It leaves the normal build
and the installed `thl` command untouched.

The [consumer test](../scripts/fixtures/semantic-consumer.mjs) imports the
package by name. To read an original artifact file in this test package,
pass the bytes directly to the compiler.

```ts
import { readFileSync } from "node:fs";
import { compileBytes } from "@0xbuff/throughline";

const trace = compileBytes(readFileSync("model.json"));
const last = trace.frameCount - 1;
const changes = trace.diff(0, last);
for (const change of changes) {
  const frame = trace.frameOfEvent(change.eventId);
  console.log(frame, trace.eventById(change.eventId).action);
}
```

Use `compileDocument` for a bare artifact or plan-free envelope and
`compileTrusted` only for data from your own builder. Frame zero is
`@initial`. A static model has exactly that frame and an empty diff.
`frameIdAt(index)` and `frameIndexOf(id)` translate between the two
forms. `valueAt` reads storage at a frame index. `valueOf` reads a
specific occurrence, such as a captured input at its original frame.
For `occurrences` and `links`, start at offset zero and pass the returned
`next` offset until it is null.

## Release boundaries

The CLI/Node host source does not publish a package or authorize
deployment. The package release belongs to TL-U19. The live
documentation-app upgrade belongs to TL-U20 and must use a verified
published version. The proposed first schema-2 package is 0.2.0,
pending separate availability and release approval.
