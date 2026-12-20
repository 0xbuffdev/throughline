/**
 * Reproducible teaching evidence, independent of visualization or a domain DSL.
 * Explanation and questions are matched to this exact authored artifact.
 * Correctness is checked separately; editorial prose is not inferred at runtime.
 */
export type ReferenceQuestion = Readonly<{
	id: string;
	question: string;
	expectedAnswer: string;
	/** Exact declared evidence events supporting the expected answer. */
	evidenceEventIds: readonly string[];
}>;

export type Lesson = Readonly<{
	id: string;
	title: string;
	description: string;
	/** Static baseline for comprehension comparisons, not a measured outcome. */
	explanation: string;
	questions: readonly ReferenceQuestion[];
	/** Limits of evidence and scope that a reader must not infer away. */
	caveats: readonly string[];
}>;

export const factorialLesson: Lesson = {
	id: "factorial",
	title: "Factorial call stack",
	description: "Trace the four modeled stack frames and their explicit return values.",
	explanation: "To evaluate factorial(4), the authored model pushes calls for 4, 3, 2 and 1. The base case returns 1. As each frame unwinds, the returned values are 2, 6 and 24. Each frame and return is an explicit authored write; a drawn link does not execute the recursion.",
	questions: [
		{ id: "factorialDepth", question: "What is the maximum modeled call-stack depth?",
			expectedAnswer: "Four frames, reached at factorial(1), before any return.",
			evidenceEventIds: ["push1"] },
		{ id: "factorialBase", question: "What value does the base case return?",
			expectedAnswer: "1, as explicitly recorded by the base-case return.",
			evidenceEventIds: ["return1"] },
		{ id: "factorialFinal", question: "What does factorial(4) evaluate to, and which step records it?",
			expectedAnswer: "24; the Return factorial(4) step explicitly writes the final result.",
			evidenceEventIds: ["value24", "factorialResult"] },
	],
	caveats: [
		"This is an authored mathematical call-stack model, not a trace of JavaScript, Rust or an actual runtime's stack frames.",
		"Graph relations illustrate declared dependencies; they do not send messages, change values or imply stack layout in physical memory.",
	],
};

export const matrixLesson: Lesson = {
	id: "matrix",
	title: "Matrix multiplication",
	description: "Calculate all four cells of a 2×2 product, with inspectable row/column terms.",
	explanation: "For A = [[1, 2], [3, 4]] and B = [[5, 6], [7, 8]], each result cell is a row–column dot product. In row-major order, the explicit products produce C[0][0] = 19, C[0][1] = 22, C[1][0] = 43, C[1][1] = 50. The state history exposes each nested write and the corresponding operands.",
	questions: [
		{ id: "matrixFirst", question: "Why is C[0][0] equal to 19?",
			expectedAnswer: "The first row and first column yield 1 × 5 + 2 × 7 = 19.",
			evidenceEventIds: ["terms00", "write00"] },
		{ id: "matrixSecondRow", question: "What is the final second row of C?",
			expectedAnswer: "[43, 50], from 3 × 5 + 4 × 7 and 3 × 6 + 4 × 8.",
			evidenceEventIds: ["write10", "write11"] },
		{ id: "matrixMutation", question: "Does a read-arrow or view calculate a matrix cell?",
			expectedAnswer: "No. Only an explicit write event commits each cell; relations merely identify the declared operands.",
			evidenceEventIds: ["write00", "write01", "write10", "write11"] },
	],
	caveats: [
		"Cell values and dot products are authored and independently checked; the renderer never performs matrix arithmetic.",
		"Zero-filled output cells are an explicitly chosen teaching initialization, not proof that an actual implementation starts with zeroed storage.",
	],
};

export const binaryLesson: Lesson = {
	id: "binary",
	title: "Binary addition",
	description: "Inspect each low-to-high bit write and carry in a 4-bit addition.",
	explanation: "Add 1011₂ (11) to 0110₂ (6), starting at the least significant bit. The output bits, right to left, are 1, 0, 0 and 0. A carry-out of 1 remains after the highest operand bit, so the full five-bit result is 10001₂ = 17. Each carry and output bit is an explicit modeled write.",
	questions: [
		{ id: "binaryFirstCarry", question: "At which bit position does the first carry become 1?",
			expectedAnswer: "At bit 1 from the right: 1 + 1 + 0 yields bit 0 and carry 1.",
			evidenceEventIds: ["sumBit1", "carryBit1"] },
		{ id: "binaryWidth", question: "Why is the answer five bits wide?",
			expectedAnswer: "The most significant 4-bit addition produces a carry-out of 1, which is explicitly stored as the leading fifth bit.",
			evidenceEventIds: ["carryBit3", "leadingCarry"] },
		{ id: "binaryTotal", question: "What is the exact unsigned decimal result?",
			expectedAnswer: "17; 11 + 6 = 17, represented as 10001 in binary.",
			evidenceEventIds: ["leadingCarry", "decimalSum"] },
	],
	caveats: [
		"This is unsigned 4-bit operand arithmetic with a five-bit result, not signed two's-complement addition or overflow behavior for a fixed-width machine.",
		"The relation lines indicate operand dependencies; no bus transfer or hardware propagation timing is modeled.",
	],
};

export const checkoutLesson: Lesson = {
	id: "checkout",
	title: "Distributed checkout recovery",
	description: "Compare modeled sends, provider evidence, worker uncertainty and explicitly persisted recovery.",
	explanation: "A hypothetical checkout records a pending order. The Checkout API requests a queued job, the queue dispatches it and the worker sends a charge with idempotency key pay-ord-1042. The fictional provider records one charge, but the worker has no modeled reply and times out. Timeout alone establishes no decline and does not prove a network packet was lost. The worker requests and receives a second job with the same key. The scenario explicitly assumes that this provider deduplicates the retry. A separately modeled reply reaches the worker, and explicit writes persist the local receipt and paid order. The worker reports the result to the Checkout API, which sends the customer confirmation. Message phases alone never mutate committed state.",
	questions: [
		{ id: "checkoutSend", question: "Does the first charge send prove that the provider received or persisted payment?",
			expectedAnswer: "No. The first send is a distinct event; simulated provider receipt and a charged-state write appear only in the next step.",
			evidenceEventIds: ["chargeFirstSent", "chargeFirstReceived", "providerCharged"] },
		{ id: "checkoutTimeout", question: "Can a worker classify the first payment as declined after the timeout?",
			expectedAnswer: "No. The worker's outcome remains unknown. The timeout does not establish failure or prove a reply was lost.",
			evidenceEventIds: ["workerTimeout"] },
		{ id: "checkoutIdempotency", question: "Why does this scenario retain one charge after retry?",
			expectedAnswer: "It explicitly assumes a fictional provider that deduplicates requests by the repeated pay-ord-1042 key; other providers are not implied.",
			evidenceEventIds: ["chargeFirstSent", "providerCharged", "chargeRetrySent", "providerDedup"] },
		{ id: "checkoutPersistence", question: "At which events is paid state locally recorded?",
			expectedAnswer: "The local receipt is paid at receiptPaid; the order at orderPaid. Neither was automatically updated by the reply or message phases.",
			evidenceEventIds: ["resultReceived", "receiptPaid", "orderPaid"] },
		{ id: "checkoutNotify", question: "Does sending the final notification prove the customer sees confirmed status?",
			expectedAnswer: "No. The customer state changes only with the explicit noticeReceived and customerConfirmed events.",
			evidenceEventIds: ["noticeSent", "noticeReceived", "customerConfirmed"] },
	],
	caveats: [
		"This is a hypothetical authored simulation, not payment-provider telemetry, a guarantee of idempotency or proof that any real acknowledgement was lost.",
		"The simulated provider's one-charge record is explicitly modeled, while worker knowledge remains unknown until a separate received result.",
		"Message sent, received and processed phases are independent evidence; they never implicitly persist orders, charges or receipts.",
	],
};
