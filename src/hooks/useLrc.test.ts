import { describe, expect, it } from "vitest";
import { ActionType, initLrcState, lrcReducer } from "./useLrc.js";

describe("LRC timing history", () => {
    it("undoes and redoes timestamp edits", () => {
        const initial = initLrcState(() => ({ text: "first\nsecond", options: {}, select: 0 }));
        const timed = lrcReducer(initial, { type: ActionType.time, payload: 1.25 });
        expect(timed.lyric[0].time).toBe(1.25);
        expect(timed.historyPast).toHaveLength(1);

        const undone = lrcReducer(timed, { type: ActionType.undo, payload: undefined });
        expect(undone.lyric[0].time).toBeUndefined();
        expect(undone.historyFuture).toHaveLength(1);

        const redone = lrcReducer(undone, { type: ActionType.redo, payload: undefined });
        expect(redone.lyric[0].time).toBe(1.25);
    });

    it("keeps playback refreshes out of the undo history", () => {
        const initial = initLrcState(() => ({ text: "[00:01.000]first", options: {}, select: 0 }));
        const refreshed = lrcReducer(initial, { type: ActionType.refresh, payload: 1.1 });
        expect(refreshed.historyPast).toHaveLength(0);
    });

    it("advances after capture and restores the working line on undo", () => {
        const initial = initLrcState(() => ({ text: "first\nsecond", options: {}, select: 0 }));
        const captured = lrcReducer(initial, { type: ActionType.next, payload: 2.5 });
        expect(captured.lyric[0].time).toBe(2.5);
        expect(captured.selectIndex).toBe(1);

        const undone = lrcReducer(captured, { type: ActionType.undo, payload: undefined });
        expect(undone.lyric[0].time).toBeUndefined();
        expect(undone.selectIndex).toBe(0);
    });

    it("replaces an AI-generated axis without losing undo history", () => {
        const initial = initLrcState(() => ({ text: "[ti: Demo]\nOne\nTwo", options: {}, select: 0 }));
        const aligned = lrcReducer(initial, {
            type: ActionType.replaceLyrics,
            payload: [{ time: 1, text: "One" }, { time: 2, text: "Two" }],
        });
        expect(aligned.info.get("ti")).toBe("Demo");
        expect(aligned.lyric.map((line) => line.time)).toEqual([1, 2]);
        expect(lrcReducer(aligned, { type: ActionType.undo, payload: undefined }).lyric)
            .toEqual(initial.lyric);
    });

    it("does not create history when an advanced edit leaves line text and time unchanged", () => {
        const initial = initLrcState(() => ({ text: "[00:01.000]One", options: {}, select: 0 }));
        const unchanged = lrcReducer(initial, {
            type: ActionType.replaceLyrics,
            payload: [{ time: 1, text: "One" }],
        });
        expect(unchanged).toBe(initial);
        expect(unchanged.historyPast).toHaveLength(0);
    });

    it("preserves existing song metadata when pasting lyrics without info tags, and clears on empty input", () => {
        const withInfo = lrcReducer(
            initLrcState(() => ({ text: "", options: {}, select: 0 })),
            { type: ActionType.info, payload: { name: "ti", value: "Whereabouts of Stars" } },
        );
        const pastedPlain = lrcReducer(withInfo, {
            type: ActionType.parse,
            payload: { text: "[00:10.00]Hello shining star", options: {} },
        });
        expect(pastedPlain.info.get("ti")).toBe("Whereabouts of Stars");

        const cleared = lrcReducer(pastedPlain, {
            type: ActionType.parse,
            payload: { text: "", options: {} },
        });
        expect(cleared.info.size).toBe(0);
    });

    it("invalidates stale playback bounds on parse so refresh immediately highlights new lyrics", () => {
        const firstSong = initLrcState(() => ({
            text: "[00:05.000]Old A\n[00:25.000]Old B",
            options: {},
            select: 0,
        }));
        const playingOld = lrcReducer(firstSong, { type: ActionType.refresh, payload: 12 });
        expect(playingOld.currentIndex).toBe(0);
        expect(playingOld.currentTime).toBe(5);
        expect(playingOld.nextTime).toBe(25);

        const secondSong = lrcReducer(playingOld, {
            type: ActionType.parse,
            payload: { text: "[00:08.000]New A\n[00:10.000]New B\n[00:15.000]New C", options: {} },
        });
        expect(secondSong.currentIndex).toBe(-1);
        expect(secondSong.nextIndex).toBe(-1);

        const playingNew = lrcReducer(secondSong, { type: ActionType.refresh, payload: 12 });
        expect(playingNew.currentIndex).toBe(1);
        expect(playingNew.nextIndex).toBe(2);
    });

    it("guards invalid timestamps, clears active playback indices on deleteTime, and skips no-op offsetAll", () => {
        let state = initLrcState(() => ({
            text: "[00:01.000]Line 1\n[00:04.000]Line 2",
            options: {},
            select: 0,
        }));
        state = lrcReducer(state, { type: ActionType.refresh, payload: 2 });
        expect(state.currentIndex).toBe(0);

        expect(lrcReducer(state, { type: ActionType.time, payload: Number.NaN })).toBe(state);
        const clamped = lrcReducer(state, { type: ActionType.time, payload: -3 });
        expect(clamped.lyric[0].time).toBe(0);

        const deleted = lrcReducer(state, { type: ActionType.deleteTime, payload: undefined });
        expect(deleted.lyric[0].time).toBeUndefined();
        expect(deleted.currentIndex).toBe(-1);
        expect(deleted.nextIndex).toBe(-1);
        expect(lrcReducer(deleted, { type: ActionType.deleteTime, payload: undefined })).toBe(deleted);

        const untimed = initLrcState(() => ({ text: "Plain A\nPlain B", options: {}, select: 0 }));
        expect(lrcReducer(untimed, { type: ActionType.offsetAll, payload: 0.5 })).toBe(untimed);
        expect(lrcReducer(state, { type: ActionType.offsetAll, payload: Number.NaN })).toBe(state);

        const shifted = lrcReducer(state, { type: ActionType.offsetAll, payload: 0.5 });
        expect(shifted.lyric.map((line) => line.time)).toEqual([1.5, 4.5]);
        expect(shifted.currentIndex).toBe(-1);
        const zeroed = lrcReducer(shifted, { type: ActionType.offsetAll, payload: -10 });
        expect(zeroed.lyric.map((line) => line.time)).toEqual([0, 0]);
        expect(lrcReducer(zeroed, { type: ActionType.offsetAll, payload: -1 })).toBe(zeroed);
    });

    it("walks through full line-by-line timing capture, fine tuning, seek refresh, and undo/redo", () => {
        let state = initLrcState(() => ({ text: "First\nSecond\nThird", options: {}, select: 0 }));
        state = lrcReducer(state, { type: ActionType.next, payload: 1.2 });
        state = lrcReducer(state, { type: ActionType.next, payload: 3.4 });
        state = lrcReducer(state, { type: ActionType.next, payload: 5.6 });
        expect(state.selectIndex).toBe(2);
        expect(state.lyric.map((line) => line.time)).toEqual([1.2, 3.4, 5.6]);

        const atMiddle = lrcReducer(state, { type: ActionType.refresh, payload: 4 });
        expect(atMiddle.currentIndex).toBe(1);
        expect(atMiddle.nextIndex).toBe(2);

        const seekBack = lrcReducer(atMiddle, { type: ActionType.refresh, payload: 0.5 });
        expect(seekBack.currentIndex).toBe(-1);
        expect(seekBack.nextIndex).toBe(0);
    });
});
