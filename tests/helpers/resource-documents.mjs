import { vi } from "vitest";

export function applyPaths(doc, patch) {
    for (const [key, value] of Object.entries(patch)) {
        const parts = key.split(".");
        let node = doc;
        for (const part of parts.slice(0, -1)) node = node[part] ??= {};
        node[parts.at(-1)] = structuredClone(value);
    }
}

export function resourceDoc(data = {}) {
    const doc = { flags: {}, getFlag(scope, key) { return this.flags[scope]?.[key]; }, ...data };
    doc.update = vi.fn(async patch => { applyPaths(doc, patch); return doc; });
    return doc;
}
