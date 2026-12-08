import { describe, expect, it } from "vitest";
import { isToolsRoute, parseToolsRoute, prependHash, toolRoutePath } from "./router.js";

describe("router tools sub-routes", () => {
    it("matches /tools/ without forcing a specific tool", () => {
        expect(parseToolsRoute("/tools/")).toEqual({ matched: true, tool: null });
        expect(parseToolsRoute("#/tools/")).toEqual({ matched: true, tool: null });
        expect(parseToolsRoute("/tools")).toEqual({ matched: true, tool: null });
        expect(isToolsRoute("/tools/")).toBe(true);
    });

    it("resolves canonical tool sub-routes and friendly aliases", () => {
        expect(toolRoutePath("timeline-fix")).toBe("/tools/timeline-fix/");
        expect(prependHash(toolRoutePath("overwrite"))).toBe("#/tools/overwrite/");
        expect(parseToolsRoute("/tools/timeline-fix/")).toEqual({ matched: true, tool: "timeline-fix" });
        expect(parseToolsRoute("#/tools/timeline-fix")).toEqual({ matched: true, tool: "timeline-fix" });
        expect(parseToolsRoute("/tools/lrc-fix/")).toEqual({ matched: true, tool: "timeline-fix" });
        expect(parseToolsRoute("/tools/split/")).toEqual({ matched: true, tool: "split" });
        expect(parseToolsRoute("/tools/convert/")).toEqual({ matched: true, tool: "convert" });
    });

    it("gracefully falls back for unknown tool slugs and ignores other routes", () => {
        expect(parseToolsRoute("/tools/unknown-tool/")).toEqual({ matched: true, tool: null });
        expect(parseToolsRoute("/editor/")).toEqual({ matched: false, tool: null });
        expect(isToolsRoute("/preferences/")).toBe(false);
    });
});
