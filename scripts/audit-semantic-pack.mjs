import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), "throughline-semantic-"));
const pkg = join(scratch, "package");
const consumer = join(scratch, "consumer");
const run = (command, args, cwd, env = process.env) =>
	execFileSync(command, args, { cwd, env, stdio: "inherit", timeout: 180_000 });
const read = file => JSON.parse(readFileSync(file, "utf8"));

try {
	// Build all entry points in one pass. A reviewed manifest must be recognized
	// across root, Node and Remark imports without exporting any registry.
	run("pnpm", ["exec", "tsdown"], root, { ...process.env, THL_AUDIT_SCHEMA_3: "1" });
	mkdirSync(pkg);
	mkdirSync(consumer);
	const dist = join(pkg, "dist");
	cpSync(join(root, "node_modules/.cache/throughline-schema-3/dist"), dist, { recursive: true });
	const { name, engines, bin, dependencies, exports: paths, type, license } = read(join(root, "package.json"));
	const keys = [".", "./examples", "./node", "./remark"];
	const parsers = ["remark-mdx", "remark-parse", "unified"];
	writeFileSync(join(pkg, "package.json"), JSON.stringify({
		name, engines, bin, type, license, private: true, version: "0.0.0-semantic",
		exports: Object.fromEntries(keys.map(key => [key, paths[key]])),
		dependencies: Object.fromEntries(parsers.map(id => [id, dependencies[id]])),
		files: ["dist", "COPYRIGHT.md", "LICENSE"],
	}));
	for (const file of ["COPYRIGHT.md", "LICENSE"]) copyFileSync(join(root, file), join(pkg, file));
	const maps = readdirSync(dist, { recursive: true }).filter(file => file.endsWith(".js.map"));
	const sources = maps.flatMap(file => read(join(dist, file)).sources).map(path => path.replaceAll("\\", "/"));
	assert(sources.some(path => path.endsWith("/v3/compiler.ts")), "Missing semantic compiler");
	for (const source of sources)
		assert(!/\/(?:v2|react|domains)\/|\/src\/(?:compiler|dsl|index|examples)\.ts$/.test(source),
			"Unexpected module in the schema 3 archive: " + source);

	run("npm", ["pack", "--ignore-scripts", "--silent", "--pack-destination", scratch], pkg);
	const archives = readdirSync(scratch).filter(file => file.endsWith(".tgz"));
	assert.equal(archives.length, 1);
	writeFileSync(join(consumer, "package.json"), JSON.stringify({ private: true, type: "module" }));
	run("npm", ["install", "--no-fund", "--no-audit", "--ignore-scripts", "--no-package-lock", "--omit=peer",
		join(scratch, archives[0])], consumer);
	assert(!existsSync(join(consumer, "node_modules/react")));
	const installed = join(consumer, "node_modules", name);
	const manifest = read(join(installed, "package.json"));
	assert.equal(manifest.private, true);
	assert.deepEqual(Object.keys(manifest.exports), keys);
	for (const key of keys) {
		for (const file of Object.values(paths[key])) assert(existsSync(join(installed, file)), file);
	}
	for (const file of ["semantic-types.ts", "semantic-consumer.mjs"])
		copyFileSync(join(root, "scripts/fixtures", file), join(consumer, file));
	run(process.execPath, [join(root, "node_modules/typescript/bin/tsc"), "--strict", "--noEmit",
		"--target", "ES2022", "--module", "NodeNext", "--moduleResolution", "NodeNext", "semantic-types.ts"], consumer);
	run(process.execPath, ["semantic-consumer.mjs"], consumer);
	console.log("Schema 3 archive passed NodeNext declarations, independent Node replay, CLI and Remark checks.");
} finally {
	rmSync(scratch, { recursive: true, force: true });
}
