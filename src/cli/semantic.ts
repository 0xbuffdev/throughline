import { artifactRelativePath, ThroughlineAuthoringError } from "../host/authoring";
import { DocumentAuthoringBudget } from "../host/limits";
import { TrustedFileError } from "../node/files";
import { markdownFormat, scanMarkdownFences, type MarkdownFence } from "../node/markdown";
import { SemanticRoot, WireFileError } from "../node/semantic";
import { AuthoringError, resolveThlBody } from "../v3/authoring";
import { SemanticError } from "../v3/issue";
import {
	argumentsOf, defaultIO, flag, keysOnly, ThroughlineCliError, usage, type Arguments, type CliIO,
} from "./arguments";

const HELP = [
	"Throughline schema-3 CLI (offline, Node 24+)",
	"  thl validate FILE [--root ROOT]",
	"  thl materialize --document FILE --ordinal N --artifact ENVELOPE --manifest FILE [--root ROOT]",
	"  thl check FILE_OR_DIR [--manifest FILE] [--root ROOT]",
	"Use root-relative POSIX paths. Materialization requires an envelope and always resets review.",
].join("\n");

function category(code: string) {
	switch (code) {
		case "syntax": return "THL_ARTIFACT_SYNTAX";
		case "version": return "THL_ARTIFACT_VERSION";
		case "limit": return "THL_ARTIFACT_LIMIT";
		case "reference": return "THL_ARTIFACT_REFERENCE";
		case "conflict": return "THL_ARTIFACT_CONFLICT";
		case "hash": return "THL_DIGEST";
		case "unsupported": return "THL_UNSUPPORTED_DOCUMENT";
		case "shape": case "unsafe": case "duplicate": return "THL_ARTIFACT_SHAPE";
		default: return "THL_ARTIFACT_COMPILATION";
	}
}

function diagnostic(error: unknown, location = ""): string {
	const where = location ? location + ": " : "";
	if (error instanceof SemanticError) {
		const { code, pointer, start, end } = error.issue;
		const file = error instanceof WireFileError ? error.file + error.point + ": " : "";
		const label = error instanceof WireFileError && error.manifest ? "THL_MANIFEST" : category(code);
		const span = start === undefined ? "" : " UTF-16 [" + start + "," + end + ")";
		return label + ": " + where + file + code + " at " + JSON.stringify(pointer.slice(0, 1024)) + span;
	}
	if (error instanceof AuthoringError) return error.code + ": " + where + (error.pointer || "invalid binding");
	if (error instanceof ThroughlineCliError || error instanceof TrustedFileError ||
		error instanceof ThroughlineAuthoringError)
		return error.code + ": " + where + error.message.replace(/^[A-Z_]+: /, "");
	return "THL_INTERNAL: " + where + "unexpected host failure";
}

function fenceLocation(document: string, fence: MarkdownFence) {
	return document + ":" + fence.line + ":" + fence.column + " thl #" + fence.ordinal;
}

function unqualified(fence: MarkdownFence) {
	if (fence.meta !== null)
		throw new ThroughlineCliError("THL_SYNTAX", "only unqualified thl fences are supported");
}

function ordinal(args: Arguments) {
	const raw = flag(args, "ordinal");
	if (!/^(?:0|[1-9]\d*)$/.test(raw) || !Number.isSafeInteger(Number(raw)))
		usage("--ordinal must be a zero-based safe integer");
	return Number(raw);
}

/** Internal entry while all public consumers migrate together. */
export function runSemanticCli(argv: readonly string[], io: CliIO = defaultIO): number {
	let location = "";
	try {
		const [command, ...values] = argv;
		if (command === undefined || command === "help" || command === "--help") {
			io.out(HELP);
			return command === undefined ? 1 : 0;
		}
		if (!["validate", "materialize", "check"].includes(command)) usage("unknown command");
		const args = argumentsOf(values);
		const root = new SemanticRoot(args.options.root ?? process.cwd());
		if (command === "validate") {
			keysOnly(args, ["root"]);
			if (args.positionals.length !== 1) usage("validate expects one JSON file");
			const path = artifactRelativePath(args.positionals[0]);
			const { trace, documentSha256 } = root.validate(path);
			io.out("THL_OK validate " + path + " schema=3 id=" + trace.artifact.id +
				" steps=" + trace.artifact.steps.length + " artifactSha256=" + trace.sha256 +
				" documentSha256=" + documentSha256);
			return 0;
		}
		if (command === "materialize") {
			if (args.positionals.length) usage("materialize takes named arguments only");
			const document = artifactRelativePath(flag(args, "document"));
			const envelope = flag(args, "artifact");
			const manifest = flag(args, "manifest");
			const position = ordinal(args);
			location = document;
			const fences = scanMarkdownFences(root.read(document), { format: markdownFormat(document) });
			const fence = fences.find(f => f.ordinal === position);
			if (!fence) throw new ThroughlineCliError("THL_UNRESOLVED", "missing thl #" + position);
			location = fenceLocation(document, fence);
			unqualified(fence);
			root.materialize(document, position, fence.body, envelope, manifest);
			io.out("THL_UNREVIEWED materialize " + location + " -> " + envelope + " (manifest " + manifest + ")");
			return 0;
		}

		keysOnly(args, ["root", "manifest"]);
		if (args.positionals.length !== 1) usage("check expects one Markdown file or directory");
		const paths = root.walkMarkdown(args.positionals[0]);
		const host = args.options.manifest === undefined ? undefined : root.reviewedHost(args.options.manifest);
		// Stage compact coordinates only. A failed document cannot leave
		// partial successes or serialized model data in the output stream.
		const reports: Uint32Array[] = [];
		let checked = 0;
		for (const document of paths) {
			location = document;
			const budget = new DocumentAuthoringBudget();
			const fences = scanMarkdownFences(root.read(document), { format: markdownFormat(document) })
				.filter(f => f.ordinal !== null);
			const points = new Uint32Array(2 * fences.length);
			for (const fence of fences) {
				const position = fence.ordinal!;
				location = fenceLocation(document, fence);
				unqualified(fence);
				resolveThlBody(fence.body, host && { ...host, document, ordinal: position }, budget);
				points[2 * position] = fence.line;
				points[2 * position + 1] = fence.column;
			}
			checked += fences.length;
			reports.push(points);
		}
		reports.forEach((points, i) => {
			for (let k = 0; k < points.length; k += 2)
				io.out("THL_OK check " + paths[i] + ":" + points[k] + ":" + points[k + 1] + " thl #" + k / 2);
		});
		io.out("THL_OK checked " + paths.length + " document(s), " + checked + " thl block(s)");
		return 0;
	} catch (error) {
		io.err(diagnostic(error, location));
		return 1;
	}
}
