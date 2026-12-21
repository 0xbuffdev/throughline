import { SemanticRoot } from "../node/semantic";

export { TrustedFileError } from "../node/files";
export { scanMarkdownFences } from "../node/markdown";
export type { MarkdownFence, MarkdownFormat } from "../node/markdown";

export type NodeHostOptions = {
	readonly root: string;
	readonly manifestPath: string;
};

/** Only the host chooses the root and manifest. Consumers receive read
 * capabilities, never draft editing or approval. Inline JSON needs no host. */
export function createNodeThroughlineHost(options: NodeHostOptions) {
	return new SemanticRoot(options.root).reviewedHost(options.manifestPath);
}
