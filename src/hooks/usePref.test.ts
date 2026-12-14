import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => vi.unstubAllGlobals());

describe("usePref", () => {
    it("normalizes regional browser locales and sanitizes corrupted stored preferences", async () => {
        vi.stubGlobal("i18n", {
            langCodeList: ["en-US", "ja", "ko-KR", "pl-PL", "pt-BR", "sk-SK", "zh-CN", "zh-HK", "zh-TW"],
        });
        vi.stubGlobal("navigator", { language: "ja-JP", languages: ["ja-JP", "en-US"] });
        const { usePref } = await import("./usePref.js");
        const BrowserDetected = () => {
            const [state] = usePref(() => "{}");
            return createElement("span", null, state.lang);
        };
        expect(renderToStaticMarkup(createElement(BrowserDetected))).toBe("<span>ja</span>");

        const Corrupted = () => {
            const [state] = usePref(() =>
                JSON.stringify({
                    lang: "fr-FR",
                    fixed: 99,
                    spaceStart: 1e9,
                    themeColor: "not-a-hex",
                })
            );
            return createElement("span", null, `${state.lang}:${state.fixed}:${state.spaceStart}:${state.themeColor}`);
        };
        expect(renderToStaticMarkup(createElement(Corrupted))).toBe("<span>en-US:3:16:#f58ea8</span>");
    });

    it("normalizes toolOrder and validates default export formats", async () => {
        const { defaultToolOrder, normalizeToolOrder, reorderToolOrder, targetDropIndex } = await import(
            "./usePref.js"
        );
        expect(normalizeToolOrder(["replace", "unknown", "replace", "split"]).slice(0, 3)).toEqual([
            "replace",
            "split",
            defaultToolOrder[0],
        ]);
        expect(normalizeToolOrder(["replace", "split"])).toHaveLength(defaultToolOrder.length);
        expect(reorderToolOrder(["overwrite", "time", "split"], 0, 2)).toEqual(["time", "split", "overwrite"]);
        expect(reorderToolOrder(["overwrite", "time", "split"], 2, 2)).toEqual(["overwrite", "time", "split"]);
        expect(reorderToolOrder(["overwrite", "time", "split"], -1, 10)).toEqual(["overwrite", "time", "split"]);

        const bounds = [
            { top: 0, height: 40 },
            { top: 44, height: 40 },
            { top: 88, height: 40 },
        ];
        expect(targetDropIndex(bounds, 10)).toBe(0);
        expect(targetDropIndex(bounds, 50)).toBe(1);
        expect(targetDropIndex(bounds, 120)).toBe(2);
    });

    it("defaults Cloud AI preferences to Gemini Official with Gemini 4 Neon and sanitizes invalid values", async () => {
        vi.stubGlobal("i18n", { langCodeList: ["en-US", "zh-CN"] });
        vi.stubGlobal("navigator", { language: "zh-CN", languages: ["zh-CN"] });
        const { usePref } = await import("./usePref.js");
        const Defaults = () => {
            const [state] = usePref(() => "{}");
            return createElement(
                "span",
                null,
                `${state.aiEngine}:${state.aiCloudProvider}:${state.aiGeminiModel}:${state.aiOpenRouterModel}`,
            );
        };
        expect(renderToStaticMarkup(createElement(Defaults))).toBe(
            "<span>cloud:gemini:gemini-4-neon:google/gemini-4-neon</span>",
        );

        const Sanitized = () => {
            const [state] = usePref(() =>
                JSON.stringify({
                    aiEngine: "invalid",
                    aiCloudProvider: "unsupported",
                    aiGeminiModel: "   ",
                    seekStepMs: 250,
                })
            );
            return createElement(
                "span",
                null,
                `${state.aiEngine}:${state.aiCloudProvider}:${state.aiGeminiModel}:${state.seekStepMs}`,
            );
        };
        expect(renderToStaticMarkup(createElement(Sanitized))).toBe("<span>cloud:gemini:gemini-4-neon:250</span>");
    });
});
