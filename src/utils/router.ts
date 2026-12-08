import ROUTER from "#const/router.json" assert { type: "json" };
import { defaultToolOrder, type ToolId } from "../hooks/usePref.js";

const validTools = new Set<string>(defaultToolOrder);

const toolRouteAliases: Readonly<Record<string, ToolId>> = {
    "lrc-fix": "timeline-fix",
};

export function prependHash(path: string): string {
    return "#" + path;
}

export function toolRoutePath(tool: ToolId): string {
    return `${ROUTER.tools}${tool}/`;
}

export function parseToolsRoute(hashOrPath: string): { matched: boolean; tool: ToolId | null } {
    const raw = hashOrPath.startsWith("#") ? hashOrPath.slice(1) : hashOrPath;
    const withoutQuery = raw.split("?", 1)[0];
    const normalized = withoutQuery.endsWith("/") ? withoutQuery : `${withoutQuery}/`;

    if (normalized === ROUTER.tools) {
        return { matched: true, tool: null };
    }
    if (!normalized.startsWith(ROUTER.tools)) {
        return { matched: false, tool: null };
    }

    const rest = normalized.slice(ROUTER.tools.length).replace(/\/+$/u, "");
    if (!rest || rest.includes("/")) {
        return { matched: true, tool: null };
    }

    const slug = rest.toLowerCase();
    if (validTools.has(slug)) {
        return { matched: true, tool: slug as ToolId };
    }
    const alias = toolRouteAliases[slug];
    if (alias) {
        return { matched: true, tool: alias };
    }
    return { matched: true, tool: null };
}

export function isToolsRoute(hashOrPath: string): boolean {
    return parseToolsRoute(hashOrPath).matched;
}
