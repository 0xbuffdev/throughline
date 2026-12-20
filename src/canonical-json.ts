/**
 * Encode already-validated JSON data without passing objects/arrays to
 * JSON.stringify: even ordinary arrays inherit Object.prototype.toJSON.
 * Primitive encoding is safe; key sorting provides canonical object order.
 */
export function encodeJson(value: unknown): string {
	if (value === null || typeof value !== "object")
		return JSON.stringify(value);
	if (Array.isArray(value)) {
		let output = "[";
		for (let i = 0; i < value.length; i++)
			output += (i ? "," : "") + encodeJson(value[i]);
		return output + "]";
	}
	let output = "{";
	let first = true;
	for (const key of Object.keys(value).sort()) {
		output += (first ? "" : ",") + JSON.stringify(key) + ":" +
			encodeJson((value as Record<string, unknown>)[key]);
		first = false;
	}
	return output + "}";
}
