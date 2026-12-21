// Development entry only. Keep it outside the public distribution.
import { build } from "vite";

await build({
	configFile: false,
	envFile: false,
	build: {
		ssr: "src/cli/semantic-main.ts",
		target: "es2022",
		outDir: "node_modules/.cache/throughline-semantic",
		emptyOutDir: false,
		rolldownOptions: { output: { entryFileNames: "thl.mjs" } },
	},
});
