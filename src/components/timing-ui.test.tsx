import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdvancedActionType, advancedLyricsReducer, initAdvancedLyricsState } from "../hooks/useAdvancedLyrics.js";
import { KeyBindingsContext } from "../hooks/useKeyBindings.js";
import { initLrcState } from "../hooks/useLrc.js";
import { defaultToolOrder, type State as PrefState, themeColor, ThemeMode } from "../hooks/usePref.js";
import zhCN from "../languages/zh-CN.json" assert { type: "json" };
import { parseEnhancedLrc } from "../utils/advanced-lyrics.js";
import { DEFAULT_GEMINI_MODEL, DEFAULT_OPENROUTER_MODEL } from "../utils/cloud-ai-alignment.js";
import { defaultKeyBindings } from "../utils/default-keybindings.js";
import { appContext, langContext } from "./app.context.js";
import { AsidePanel } from "./asidepanel.js";
import { Editor } from "./editor.js";
import { Synchronizer, SyncMode } from "./synchronizer.js";
import { Tools } from "./tools.js";

const createMemoryStorage = (): Storage => {
    const store = new Map<string, string>();
    return {
        get length() {
            return store.size;
        },
        clear: () => store.clear(),
        getItem: (key: string) => store.get(key) ?? null,
        key: (index: number) => Array.from(store.keys())[index] ?? null,
        removeItem: (key: string) => {
            store.delete(key);
        },
        setItem: (key: string, value: string) => {
            store.set(key, String(value));
        },
    };
};

const makePrefState = (overrides: Partial<PrefState> = {}): PrefState => ({
    lang: "zh-CN",
    spaceStart: 0,
    spaceEnd: 0,
    fixed: 3,
    builtInAudio: false,
    showWaveform: true,
    screenButton: false,
    themeColor: themeColor.pink,
    themeMode: ThemeMode.auto,
    seekStepMs: 5000,
    fineTuneMs: 100,
    interactiveSeek: false,
    allowBackgroundAudio: false,
    aiEngine: "cloud",
    aiCloudProvider: "gemini",
    aiGeminiModel: DEFAULT_GEMINI_MODEL,
    aiOpenRouterModel: DEFAULT_OPENROUTER_MODEL,
    aiCloudThinking: false,
    aiLinePrompt: "",
    aiWordPrompt: "",
    aiAlignmentEnabled: false,
    aiGpuAcceleration: true,
    keepAiTaskCache: false,
    advancedLyricsEnabled: true,
    lineCaptureMode: "standard",
    lineWaveformAutoAdvance: false,
    lineWaveformPlayAfterSet: false,
    wordCaptureMode: "tap",
    timingWaveformView: "waveform",
    timingWaveformZoom: 84,
    timingWaveformAmplitude: 1,
    timingSpectrumBrightness: 1,
    timingWaveformHeight: 30,
    wordTimingCompensationMs: 0,
    wordPreviewLeadMs: 750,
    defaultLineExportFormat: "lrc",
    defaultWordExportFormat: "enhanced-lrc",
    toolOrder: [...defaultToolOrder],
    keyBindings: defaultKeyBindings,
    ...overrides,
});

const renderWithContext = (element: React.ReactElement, prefOverrides: Partial<PrefState> = {}): string => {
    const prefState = makePrefState(prefOverrides);
    const noopDispatch = () => undefined;
    return renderToStaticMarkup(
        createElement(
            langContext.Provider,
            { value: zhCN },
            createElement(
                appContext.Provider,
                {
                    value: {
                        lang: zhCN,
                        prefState,
                        prefDispatch: noopDispatch,
                        trimOptions: { trimStart: true, trimEnd: true },
                    },
                },
                createElement(KeyBindingsContext.Provider, { value: prefState.keyBindings }, element),
            ),
        ),
    );
};

let unexpectedConsoleErrors: unknown[][] = [];

beforeEach(() => {
    unexpectedConsoleErrors = [];
    const originalError = console.error;
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
        if (typeof args[0] === "string" && args[0].includes("useLayoutEffect does nothing on the server")) {
            return;
        }
        unexpectedConsoleErrors.push(args);
        originalError(...args);
    });
    vi.stubGlobal("sessionStorage", createMemoryStorage());
    vi.stubGlobal("localStorage", createMemoryStorage());
    vi.stubGlobal("navigator", { language: "zh-CN", languages: ["zh-CN"], platform: "Win32" });
});

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    expect(unexpectedConsoleErrors).toEqual([]);
});

describe("timing and UI component rendering", () => {
    it("renders line standard synchronizer with toolbar, aside panel, and optional screen button", () => {
        const lrcState = initLrcState(() => ({
            text: "[00:01.000]First line\n[00:02.500]Second line",
            options: {},
            select: 0,
        }));
        const html = renderWithContext(
            createElement(Synchronizer, {
                state: lrcState,
                dispatch: () => undefined,
                advancedState: initAdvancedLyricsState(""),
                advancedDispatch: () => undefined,
                timingMode: "line",
            }),
            { screenButton: true, lineCaptureMode: "standard" },
        );

        expect(html).toContain("timing-page follow-selection line-mode");
        expect(html).toContain("aside-panel");
        expect(html).toContain("timing-capture");
        expect(html).toContain("space-button");
        expect(html).toContain("First line");
        expect(html).toContain("Second line");
        expect(html).not.toContain("glow  ");
    });

    it("renders line waveform mode with waveform workspace and hides standard capture button", () => {
        const lrcState = initLrcState(() => ({
            text: "[00:05.000]Chorus line",
            options: {},
            select: 0,
        }));
        const html = renderWithContext(
            createElement(Synchronizer, {
                state: lrcState,
                dispatch: () => undefined,
                advancedState: initAdvancedLyricsState(""),
                advancedDispatch: () => undefined,
                timingMode: "line",
            }),
            { lineCaptureMode: "waveform", screenButton: true },
        );

        expect(html).toContain("line-waveform-mode");
        expect(html).toContain("word-waveform-empty");
        expect(html).not.toContain("timing-capture");
        expect(html).not.toContain("space-button");
    });

    it("renders word timing synchronizer across tap, hold, and waveform modes without hidden aside panel", () => {
        const lrcState = initLrcState(() => ({
            text: "[00:01.000]Hello world\n[00:04.000]Next line",
            options: {},
            select: 0,
        }));
        const advancedState = advancedLyricsReducer(initAdvancedLyricsState(""), {
            type: AdvancedActionType.load,
            payload: parseEnhancedLrc("[00:01.000]<00:01.000>Hello <00:01.500>world<00:02.200>\n[00:04.000]Next line"),
        });

        const tapHtml = renderWithContext(
            createElement(Synchronizer, {
                state: lrcState,
                dispatch: () => undefined,
                advancedState,
                advancedDispatch: () => undefined,
                timingMode: "word",
            }),
            { wordCaptureMode: "tap" },
        );
        expect(tapHtml).toContain("word-timing-stage");
        expect(tapHtml).toContain("word-stage-rhythm");
        expect(tapHtml).toContain("<kbd>F</kbd>");
        expect(tapHtml).toContain("<kbd>E</kbd>");
        expect(tapHtml).not.toContain("aside-panel");

        const holdHtml = renderWithContext(
            createElement(Synchronizer, {
                state: lrcState,
                dispatch: () => undefined,
                advancedState,
                advancedDispatch: () => undefined,
                timingMode: "word",
            }),
            { wordCaptureMode: "hold" },
        );
        expect(holdHtml).toContain("word-stage-capture");
        expect(holdHtml).not.toContain("word-stage-rhythm");
        expect(holdHtml).not.toContain("aside-panel");

        const waveformHtml = renderWithContext(
            createElement(Synchronizer, {
                state: lrcState,
                dispatch: () => undefined,
                advancedState,
                advancedDispatch: () => undefined,
                timingMode: "word",
            }),
            { wordCaptureMode: "waveform" },
        );
        expect(waveformHtml).toContain("word-mode waveform-capture");
        expect(waveformHtml).toContain("word-waveform-empty");
        expect(waveformHtml).not.toContain("aside-panel");
    });

    it("honors configured default line and word export formats in Editor", () => {
        const lrcState = initLrcState(() => ({
            text: "[00:01.000]Hello world",
            options: {},
            select: 0,
        }));
        const advancedState = advancedLyricsReducer(initAdvancedLyricsState(""), {
            type: AdvancedActionType.load,
            payload: parseEnhancedLrc("[00:01.000]<00:01.000>Hello <00:01.500>world<00:02.200>"),
        });

        const lineEditorHtml = renderWithContext(
            createElement(Editor, {
                lrcState,
                lrcDispatch: () => undefined,
                advancedState,
                advancedDispatch: () => undefined,
                timingMode: "line",
                onTimingModeChange: () => undefined,
                onImportFile: async () => undefined,
                onBasicTextParsed: () => undefined,
                onMetadataChanged: () => undefined,
                onBasicLyricsReplaced: () => undefined,
                wordTimingOffer: false,
                onAcceptWordTiming: () => undefined,
                onDismissWordTiming: () => undefined,
            }),
            { defaultLineExportFormat: "srt" },
        );
        expect(lineEditorHtml).toContain(`styled-select-value">${zhCN.advancedLyrics.lineSrt}<`);

        const wordEditorHtml = renderWithContext(
            createElement(Editor, {
                lrcState,
                lrcDispatch: () => undefined,
                advancedState,
                advancedDispatch: () => undefined,
                timingMode: "word",
                onTimingModeChange: () => undefined,
                onImportFile: async () => undefined,
                onBasicTextParsed: () => undefined,
                onMetadataChanged: () => undefined,
                onBasicLyricsReplaced: () => undefined,
                wordTimingOffer: false,
                onAcceptWordTiming: () => undefined,
                onDismissWordTiming: () => undefined,
            }),
            { defaultWordExportFormat: "ttml" },
        );
        expect(wordEditorHtml).toContain(`styled-select-value">${zhCN.advancedLyrics.wordTtml}<`);
    });

    it("renders empty format converter tool cleanly without showing an error alert", () => {
        const emptyState = initLrcState(() => ({ text: "", options: {}, select: 0 }));
        const html = renderWithContext(
            createElement(Tools, {
                state: emptyState,
                dispatch: () => undefined,
                advancedDocument: null,
                routeTool: "convert",
                onTextApplied: () => undefined,
                onConversionApplied: () => undefined,
            }),
        );

        expect(html).toContain("aria-current=\"page\"");
        expect(html).not.toContain("role=\"alert\"");
        expect(html).not.toContain("tools-error");
    });

    it("renders AsidePanel with clean class names", () => {
        const lrcState = initLrcState(() => ({ text: "[00:01.000]A", options: {}, select: 0 }));
        const html = renderWithContext(
            createElement(AsidePanel, {
                syncMode: SyncMode.select,
                setSyncMode: () => undefined,
                lrcState,
                lrcDispatch: () => undefined,
                prefState: makePrefState(),
            }),
        );
        expect(html).toContain("class=\"aside-button syncmode-button ripple glow select\"");
    });
});
