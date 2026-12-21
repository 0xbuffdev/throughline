import { defineConfig } from "tsdown";

/**
 * Keep library exports and separate Node CLI entry aligned with package metadata.
 * The CSS remains an explicit, consumer-loaded source asset.
 */
const semanticAudit = process.env.THL_AUDIT_SCHEMA_3 === "1";
const standardEntries = {
	index: "src/index.ts",
	"react/index": "src/react/index.ts",
	"remark/index": "src/remark/index.ts",
	examples: "src/examples.ts",
	"node/index": "src/node/index.ts",
	"cli/main": "src/cli/main.ts",
};
const semanticEntries = {
	index: "src/v3/index.ts",
	"node/index": "src/v3/node.ts",
	"remark/index": "src/v3/remark.ts",
	examples: "src/reference/semantic/index.ts",
	"cli/main": "src/cli/semantic-main.ts",
};

export default defineConfig({
	entry: semanticAudit ? semanticEntries : standardEntries,
	outDir: semanticAudit ? "node_modules/.cache/throughline-schema-3/dist" : "dist",
	format: "esm",
	platform: "neutral",
	target: "es2022",
	fixedExtension: false,
	clean: true,
	sourcemap: true,
	dts: { sourcemap: false },
	tsconfig: "./tsconfig.build.json",
	deps: {
		// Keep optional React outside the pure compiler and prevent private imports.
		onlyImport: ["cn", "react", "react-dom", "node:fs", "node:path", "node:crypto", "remark-parse", "remark-mdx", "unified"],
	},
});
