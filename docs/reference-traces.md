# Reference traces and comprehension baselines

The current `@0xbuff/throughline/examples` export contains four schema 2
teaching models. Each uses the same validator, replay compiler and view
projections. The [lesson text and questions](../src/reference/lessons.ts)
cite the events behind each answer.

## Reviewing the schema 3 examples

The [schema 3 catalog](../src/reference/semantic/index.ts) is internal while
the package and CLI still use schema 2. Each example declares its initial
values, origins, assumptions and omissions. All four end with a complete
trace. The compiler accepts only schema 3 at this new boundary.

To check a change, run `pnpm exec vitest run src/__tests__/semantic-references.test.ts`
from the repository root. The tests replay the canonical bytes, check the
questions against their evidence and verify the following results. Frame
counts include the initial state.

| Example | Frames | Events | What to check |
| --- | ---: | ---: | --- |
| [Factorial](../src/reference/semantic/factorial.ts) | 9 | 13 | Four frames are on the stack before the base case returns 1. The final result stays null until the last return. |
| [Matrix](../src/reference/semantic/matrix.ts) | 5 | 8 | Each result cell and its two products appear together. Earlier cells retain their values. |
| [Binary](../src/reference/semantic/binary.ts) | 6 | 10 | Each bit consumes the previous carry. The final step stores the leading bit and the decimal result 17. |
| [Checkout](../src/reference/semantic/checkout.ts) | 21 | 36 | The provider records one charge. The retry writes the same count. The worker's outcome remains unknown until the reply arrives. |

The checkout provider's starting state belongs to the simulated scenario.
Its handling of repeated payment keys is an assumption of that example.
The timeout alone cannot tell the worker what happened to the first reply.

## Tracing individual operations

The four [operation examples](../src/reference/semantic/witnesses) add
intermediate evidence without changing the historical lesson timelines.
Run `pnpm exec vitest run src/__tests__/semantic-witnesses.test.ts` to
check the inputs, producers and results after serialization and replay.

| Example | Follow the evidence |
| --- | --- |
| Addition | `sumBit2` reads the XOR output from `pair2` and the carry written by `carryWrite1` at `store1`. The model supplies gate outputs. The test checks the truth table for all eight input triples. |
| Factorial | For 3!, `product3` reads the argument saved at `enter3` and the return pin from `exit2`. The child has left the stack, but its historical result remains available. |
| Bindings | Two bindings refer to the same owner before a mutable binding switches to an independent copy. The constant assignment is denied. Scope exits remove direct references and retire both owners. |
| Matrix multiplication | For [1, 2, 3] times [4, 5, 6] as a column, the checked products are 4, 10 and 18. The partial sums are 4, 14 and 32. The destination stays uncomputed until `write00` consumes the last sum. |

## How to read a reference

A reference pairs **one typed VisualArtifact** with a static explanation,
at least three comprehension questions, expected answers, exact supporting
event IDs and explicit caveats. The static explanation is a comparison baseline,
not a measured claim that the animated player improves learning outcomes.

All steps are *whole atomic commits*. A drawn link can express a declared
relationship, but it cannot write state or imply message delivery. Source IDs
connect visible items and history records to the exact authored evidence.
For a no-message reference, the sequence request falls back to an honest
state-table rather than fabricating messages.

| Reference | Truth anchor | Primary default view | Key source evidence |
| --- | --- | --- | --- |
| [Factorial](../src/reference/factorial.ts) | 4! = 24; stack depth rises to 4, then unwinds to 0 | Graph | `push1`, `return1`, `value2`, `value6`, `factorialResult` |
| [Matrix multiplication](../src/reference/matrix.ts) | [[1,2],[3,4]] × [[5,6],[7,8]] = [[19,22],[43,50]] | State table | `write00`, `write01`, `write10`, `write11` |
| [Binary addition](../src/reference/binary.ts) | 1011₂ + 0110₂ = 10001₂ = 17₁₀ | State table | `sumBit0`–`sumBit3`, `leadingCarry`, `decimalSum` |
| [Distributed checkout](../src/reference/checkout.ts) | Explicit API, queue, worker and provider handoffs. The worker's outcome stays unknown until the explicit reply. One charge **only under the fictional idempotent-provider assumption**. | Sequence | `enqueueSent`, `chargeFirstSent`, `providerCharged`, `workerTimeout`, `providerDedup`, `resultReceived`, `receiptPaid`, `orderPaid`, `paymentReportSent` |

### Factorial — what is actually modeled

The trace pushes factorial(4), factorial(3), factorial(2), then factorial(1).
The base case returns 1. Explicit return writes yield 2, then 6, then 24
while the modeled call stack empties. The maximum depth is four frames.
These are author-defined mathematical frames, **not observations of JavaScript,
Rust or a particular engine's physical stack**.

A matched question asks for the base-case return and points directly to
`return1`. Another asks for the final factorial value and cites
`value24` and `factorialResult`.

### Matrix — what is actually modeled

The left operand A is [[1,2],[3,4]] and the right operand B is
[[5,6],[7,8]]. Each of the four output cells receives an explicit
nested write after its row–column dot product has been authored.
The result is [[19,22],[43,50]]. Both inputs remain unchanged.
The references' `terms` state records pairwise products at each cell.

A matched question asks why C[0][0] equals 19 and cites `terms00`
and `write00`. No view performs matrix multiplication, and the zero
initialization is a teaching choice, not a runtime allocation claim.

### Binary — what is actually modeled

Unsigned 4-bit addends 1011 and 0110 are added from right to left.
Each step writes the corresponding bit and carry-out; a final event
writes the leading carry and decimal result. The full **5-bit** answer
is 10001, or 17. This is not signed arithmetic or a real-time hardware
simulation. The question on the first carry cites `sumBit1` and
`carryBit1`.

### Distributed checkout — what is actually modeled

A customer submits checkout. An order is explicitly saved as pending,
a payment job is queued/delivered, and the worker sends a charge.
The **fictional** provider is separately modeled as receiving and
processing that charge with one stored idempotency key.

The worker still has an **unknown** outcome because it has no modeled
reply. Its timeout is a state write, **not** proof of decline and **not**
proof that a specific packet was lost. A distinct retry message uses
the same idempotency key. The fictional provider's one-charge behavior
is an explicit assumption in the trace, not a guarantee about real
payment processors.

A later explicit reply send and receipt permits the worker's outcome to
become known. The local payment receipt and order do not become paid
until their separate writes, and the customer becomes confirmed only
after an explicit received notification. Each send, receipt, provider
processing event and persistence write has a separate evidence ID.

For example, the question *"Can the worker classify this payment as
declined after the timeout?"* has the expected answer *"No; the
outcome remains unknown"* and cites `workerTimeout`.

## Verify the artifacts independently

~~~ts
import { compileArtifact, inspectTrace, projectView, serializeArtifact } from "@0xbuff/throughline";
import { EXAMPLES } from "@0xbuff/throughline/examples";

for (const example of EXAMPLES) {
  const trace = compileArtifact(example.artifact);
  const history = inspectTrace(trace);
  const canonical = serializeArtifact(trace.artifact);
  const last = trace.frames.length - 1;
  const table = projectView(history, { kind: "state-table", frameIndex: last });
  console.log(example.id, trace.frames.length, table.summary, canonical.length);
}
~~~

The normative [truth tests](../src/__tests__/examples.test.ts) independently
check multiplication and addition math, factorial returns and stack depth,
checkout uncertainty, payment persistence order, source-event provenance,
deterministic canonical JSON and no fabricated events across views.

**What is not claimed:** human comprehension improvement, behavior of React
internals or real payment providers, missing network telemetry as proof of
packet loss, or a matrix/stack-specific renderer before its own review.

## Read the reference evidence in the compact player

Use the Graph, Sequence (where supported) or State tabs; select Inspect for the current step, an entity or a transfer. Expand Source details to compare steps, query exact modeled values and inspect cited events. Checkout's earlier/later Sequence pages preserve explicit message phases; State retains absent-entity cells and separate presence labels. This describes the native unreleased source player, not an accepted production Mermaid cutover or a published package.
