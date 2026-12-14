import { resolve } from "node:path";
import { defineConfig } from "vitest/config";
import pkg from "./package.json" with { type: "json" };

export default defineConfig({
    define: {
        "import.meta.env.app": JSON.stringify({
            hash: "test",
            updateTime: "2026-01-01T00:00:00Z",
            version: pkg.version,
        }),
    },
    css: {
        transformer: "lightningcss",
    },
    resolve: {
        alias: {
            "@lrc-maker/lrc-parser": resolve("node_modules/@lrc-maker/lrc-parser/build/esm/lrc-parser.js"),
        },
    },
    test: {
        environment: "node",
    },
});
