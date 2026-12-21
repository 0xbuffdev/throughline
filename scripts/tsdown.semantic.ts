import { library } from "../tsdown.config";

// Same bundle and declaration settings, separate output. Never clean dist.
export default library({
	index: "src/v3/index.ts",
	"node/index": "src/v3/node.ts",
	"remark/index": "src/v3/remark.ts",
	examples: "src/reference/semantic/index.ts",
	"cli/main": "src/cli/semantic-main.ts",
}, "node_modules/.cache/throughline-schema-3/dist");
