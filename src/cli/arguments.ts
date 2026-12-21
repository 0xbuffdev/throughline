export type CliIO = Readonly<{ out: (line: string) => void; err: (line: string) => void }>;
export const defaultIO: CliIO = { out: line => console.log(line), err: line => console.error(line) };

export class ThroughlineCliError extends Error {
	constructor(readonly code: string, message: string) {
		super(message);
		this.name = "ThroughlineCliError";
	}
}
export function usage(message: string): never {
	throw new ThroughlineCliError("THL_USAGE", message);
}
export type Arguments = Readonly<{ positionals: readonly string[]; options: Readonly<Record<string, string>> }>;
export function argumentsOf(values: readonly string[]): Arguments {
	const positionals: string[] = [];
	const options: Record<string, string> = Object.create(null) as Record<string, string>;
	for (let i = 0; i < values.length; i++) {
		const arg = values[i];
		if (!arg.startsWith("--")) { positionals.push(arg); continue; }
		if (!["--document", "--ordinal", "--artifact", "--manifest", "--root"].includes(arg))
			usage("unsupported option: " + arg);
		const field = arg.slice(2);
		if (Object.hasOwn(options, field)) usage("duplicate option: " + arg);
		if (i + 1 >= values.length || values[i + 1].startsWith("--"))
			usage("missing value for " + arg);
		options[field] = values[++i];
	}
	return { positionals, options };
}
export function flag(options: Arguments, key: string): string {
	const value = options.options[key];
	if (value === undefined || value === "") usage("required option --" + key);
	return value;
}
export function keysOnly(options: Arguments, allowed: string[]): void {
	for (const key of Object.keys(options.options))
		if (!allowed.includes(key)) usage("unsupported option for this command: --" + key);
}
