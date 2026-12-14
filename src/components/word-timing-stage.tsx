import { useEffect, useMemo, useRef, useState } from "react";
import type { WordCursor } from "../hooks/useAdvancedLyrics.js";
import type { WordCaptureMode } from "../hooks/usePref.js";
import {
    type AdvancedLyricsDocument,
    formatLrcTimestamp,
    lineText,
    wordTimingIssueAt,
} from "../utils/advanced-lyrics.js";
import { audioRef, currentTimePubSub } from "../utils/audiomodule.js";
import { StyledSelect } from "./styled-select.js";
import { ArrowLeftSVG, ArrowRightSVG, PlaySVG, Replay5sSVG } from "./svg.js";

interface WordTimingStageProps {
    document: AdvancedLyricsDocument;
    cursor: WordCursor;
    playbackWords: readonly WordCursor[];
    fixed: Fixed;
    mediaReady: boolean;
    syncShortcutLabel: string | null;
    shortcuts: readonly { key: string; label: string }[];
    captureMode: WordCaptureMode;
    isHolding: boolean;
    compensationMs: number;
    previewLeadMs: number;
    playbackRate: number;
    language: Language["advancedLyrics"];
    onSelectWord: (cursor: WordCursor) => void;
    onStamp: () => void;
    onSyncStart: () => void;
    onSyncEnd: () => void;
    onHoldStart: () => void;
    onHoldEnd: () => void;
    onHoldCancel: () => void;
    onCaptureModeChange: (captureMode: WordCaptureMode) => void;
    onCompensationChange: (milliseconds: number) => void;
    onPreviewLeadChange: (milliseconds: number) => void;
    onPlaybackRateChange: (rate: number) => void;
    onSeek: (milliseconds: number) => void;
    onDistributeLine: (startMs: number, endMs: number) => void;
    onRestartFromWord: () => void;
    onNextUntimed: () => void;
    onPrevious: () => void;
    onNext: () => void;
    onPreviewWord: () => void;
    onPreviewLine: () => void;
    onDeleteTime: () => void;
}

export const WordTimingStage: React.FC<WordTimingStageProps> = ({
    document,
    cursor,
    playbackWords,
    fixed,
    mediaReady,
    syncShortcutLabel,
    shortcuts,
    captureMode,
    isHolding,
    compensationMs,
    previewLeadMs,
    playbackRate,
    language,
    onSelectWord,
    onStamp,
    onSyncStart,
    onSyncEnd,
    onHoldStart,
    onHoldEnd,
    onHoldCancel,
    onCaptureModeChange,
    onCompensationChange,
    onPreviewLeadChange,
    onPlaybackRateChange,
    onSeek,
    onDistributeLine,
    onRestartFromWord,
    onNextUntimed,
    onPrevious,
    onNext,
    onPreviewWord,
    onPreviewLine,
    onDeleteTime,
}) => {
    const self = useRef(Symbol(WordTimingStage.name));
    const currentTimeRef = useRef<HTMLTimeElement>(null);
    const playheadRef = useRef<HTMLElement>(null);
    const laneRef = useRef<HTMLDivElement>(null);
    const selectedWordRef = useRef<HTMLButtonElement>(null);
    const endMarkerRef = useRef<HTMLSpanElement>(null);
    const [compensationDraft, setCompensationDraft] = useState(String(compensationMs));
    useEffect(() => {
        setCompensationDraft(String(compensationMs));
    }, [compensationMs]);
    const line = document.lines[cursor.lineIndex];
    const word = line?.words[cursor.wordIndex];
    const previousLine = document.lines[cursor.lineIndex - 1];
    const nextLine = document.lines[cursor.lineIndex + 1];
    let lastWordEnd: number | undefined;
    if (line) {
        for (let i = line.words.length - 1; i >= 0; i -= 1) {
            if (line.words[i].endMs !== undefined) {
                lastWordEnd = line.words[i].endMs;
                break;
            }
        }
    }
    const lineStartMs = line?.startMs;
    const lineEndMs = line?.endMs ?? lastWordEnd ?? nextLine?.startMs;

    useEffect(() => {
        const update = (seconds: number) => {
            if (currentTimeRef.current) {
                currentTimeRef.current.textContent = formatLrcTimestamp(seconds * 1000, fixed).slice(1, -1);
            }
            if (
                lineStartMs !== undefined && lineEndMs !== undefined && lineEndMs > lineStartMs
            ) {
                const clampedMs = Math.max(lineStartMs, Math.min(lineEndMs, Math.round(seconds * 1000)));
                laneRef.current?.setAttribute("aria-valuenow", String(clampedMs));
                if (playheadRef.current) {
                    const ratio = (clampedMs - lineStartMs) / (lineEndMs - lineStartMs);
                    playheadRef.current.style.left = `${ratio * 100}%`;
                }
            }
        };
        update(audioRef.currentTime);
        return currentTimePubSub.sub(self.current, update);
    }, [fixed, lineEndMs, lineStartMs]);

    useEffect(() => {
        const selected = cursor.end ? endMarkerRef.current : selectedWordRef.current;
        const strip = selected?.closest<HTMLElement>(".word-stage-words");
        if (!selected || !strip) return;
        const selectedRect = selected.getBoundingClientRect();
        const stripRect = strip.getBoundingClientRect();
        if (selectedRect.left >= stripRect.left + 8 && selectedRect.right <= stripRect.right - 8) return;
        strip.scrollTo({
            left: strip.scrollLeft + selectedRect.left - stripRect.left - (strip.clientWidth - selectedRect.width) / 2,
            behavior: !audioRef.paused || matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
        });
    }, [cursor.end, cursor.lineIndex, cursor.wordIndex]);

    const progress = useMemo(() => {
        let total = 0;
        let timed = 0;
        for (const candidateLine of document.lines) {
            for (const candidateWord of candidateLine.words) {
                if (!candidateWord.text) continue;
                total += 1;
                if (candidateWord.startMs !== undefined) timed += 1;
            }
        }
        return { total, timed };
    }, [document.lines]);

    const previousStampedTime = useMemo(() => {
        for (let lineIndex = cursor.lineIndex; lineIndex >= 0; lineIndex -= 1) {
            const words = document.lines[lineIndex]?.words || [];
            const start = lineIndex === cursor.lineIndex ? cursor.wordIndex - 1 : words.length - 1;
            for (let wordIndex = start; wordIndex >= 0; wordIndex -= 1) {
                if (words[wordIndex].startMs !== undefined) return words[wordIndex].startMs;
            }
        }
        return undefined;
    }, [cursor.lineIndex, cursor.wordIndex, document.lines]);

    if (!line || !word) return null;

    const displayWord = word.text.trim() || language.spaceSegment;
    const selectedStart = word.startMs === undefined
        ? language.untimed
        : formatLrcTimestamp(word.startMs, fixed).slice(1, -1);
    const selectedEnd = cursor.end || word.endMs === undefined
        ? language.openWordEnd
        : formatLrcTimestamp(word.endMs, fixed).slice(1, -1);

    return (
        <section className="word-timing-stage" aria-label={language.wordTimingWorkspace}>
            <header className="word-stage-summary">
                <div>
                    <span>{language.wordTimingWorkspace}</span>
                    <strong>{cursor.lineIndex + 1} / {document.lines.length}</strong>
                </div>
                <div className="word-stage-global-progress">
                    <span>{language.overallProgress}</span>
                    <strong>{progress.timed} / {progress.total}</strong>
                    <progress max={Math.max(1, progress.total)} value={progress.timed} />
                </div>
                <div className="word-stage-clock">
                    <span>{language.currentPlayback}</span>
                    <time ref={currentTimeRef}>00:00.000</time>
                </div>
                <div className="word-stage-clock last-stamped">
                    <span>{language.lastStamped}</span>
                    <time>
                        {previousStampedTime === undefined
                            ? "—"
                            : formatLrcTimestamp(previousStampedTime, fixed).slice(1, -1)}
                    </time>
                </div>
            </header>

            <div className="word-stage-rapid-controls">
                <div className="word-stage-mode" role="group" aria-label={language.captureMode}>
                    <span>{language.captureMode}</span>
                    <button
                        type="button"
                        className={captureMode === "tap" ? "active" : ""}
                        aria-pressed={captureMode === "tap"}
                        onClick={() => onCaptureModeChange("tap")}
                    >
                        {language.tapMode}
                    </button>
                    <button
                        type="button"
                        className={captureMode === "hold" ? "active" : ""}
                        aria-pressed={captureMode === "hold"}
                        onClick={() => onCaptureModeChange("hold")}
                    >
                        {language.holdMode}
                    </button>
                    <button
                        type="button"
                        className={captureMode === "waveform" ? "active" : ""}
                        aria-pressed={captureMode === "waveform"}
                        onClick={() => onCaptureModeChange("waveform")}
                    >
                        {language.waveformMode}
                    </button>
                </div>
                <label>
                    <span>{language.inputCompensation}</span>
                    <input
                        type="number"
                        min={-500}
                        max={500}
                        step={10}
                        value={compensationDraft}
                        onChange={(event) => {
                            const raw = event.currentTarget.value;
                            setCompensationDraft(raw);
                            const parsed = event.currentTarget.valueAsNumber;
                            if (Number.isFinite(parsed)) {
                                onCompensationChange(Math.max(-500, Math.min(500, Math.round(parsed))));
                            }
                        }}
                        onBlur={(event) => {
                            const parsed = event.currentTarget.valueAsNumber;
                            const next = Number.isFinite(parsed)
                                ? Math.max(-500, Math.min(500, Math.round(parsed)))
                                : compensationMs;
                            setCompensationDraft(String(next));
                            if (next !== compensationMs) onCompensationChange(next);
                        }}
                        onKeyDown={(event) => {
                            if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                            if (event.key === "Enter") {
                                event.preventDefault();
                                event.currentTarget.blur();
                            } else if (event.key === "Escape") {
                                event.preventDefault();
                                event.stopPropagation();
                                setCompensationDraft(String(compensationMs));
                            }
                        }}
                    />
                    <i>ms</i>
                </label>
                <label>
                    <span>{language.previewLead}</span>
                    <StyledSelect
                        value={previewLeadMs}
                        onValueChange={(value) => onPreviewLeadChange(Number(value))}
                        label={language.previewLead}
                        options={[0, 250, 500, 750, 1000, 1500, 2000].map((value) => ({ value, label: `${value} ms` }))}
                    />
                </label>
                <div className="word-stage-rate" role="group" aria-label={language.quickSpeed}>
                    <span>{language.quickSpeed}</span>
                    {[0.5, 0.75, 1, 1.25].map((rate) => (
                        <button
                            type="button"
                            key={rate}
                            disabled={!mediaReady}
                            className={Math.abs(playbackRate - rate) < 0.01 ? "active" : ""}
                            aria-pressed={Math.abs(playbackRate - rate) < 0.01}
                            onClick={() => onPlaybackRateChange(rate)}
                        >
                            {rate.toString()}×
                        </button>
                    ))}
                </div>
            </div>

            <div className="word-stage-carousel">
                <button
                    type="button"
                    className="word-stage-context previous"
                    disabled={!previousLine}
                    onClick={() => previousLine && onSelectWord({ lineIndex: cursor.lineIndex - 1, wordIndex: 0 })}
                >
                    <span>{language.previousLine}</span>
                    <strong>{previousLine ? lineText(previousLine) : "—"}</strong>
                </button>

                <div className="word-stage-active-line">
                    <span className="word-stage-line-label">{language.activeLine}</span>
                    <div className="word-stage-words">
                        {line.words.map((candidate, wordIndex) => {
                            const selected = wordIndex === cursor.wordIndex && !cursor.end;
                            const playing = playbackWords.some((playing) =>
                                playing.lineIndex === cursor.lineIndex && playing.wordIndex === wordIndex
                            );
                            const timed = candidate.startMs !== undefined;
                            const issue = wordTimingIssueAt(document, cursor.lineIndex, wordIndex);
                            return (
                                <button
                                    type="button"
                                    key={wordIndex}
                                    ref={selected ? selectedWordRef : undefined}
                                    className={`word-stage-word${selected ? " selected" : ""}${
                                        playing ? " playing" : ""
                                    }${timed ? " timed" : " untimed"}${issue ? " issue" : ""}`}
                                    aria-pressed={selected}
                                    aria-current={playing ? "true" : undefined}
                                    onClick={() => onSelectWord({ lineIndex: cursor.lineIndex, wordIndex })}
                                >
                                    <span>{candidate.text.trim() || language.spaceSegment}</span>
                                    <time>
                                        {candidate.startMs === undefined
                                            ? "—"
                                            : formatLrcTimestamp(candidate.startMs, fixed).slice(1, -1)}
                                    </time>
                                </button>
                            );
                        })}
                        {cursor.end && (
                            <span
                                ref={endMarkerRef}
                                className="word-stage-word selected word-stage-ending"
                                aria-current="step"
                            >
                                <span>{language.wordEnd}</span>
                                <time>{selectedEnd}</time>
                            </span>
                        )}
                    </div>
                </div>

                <button
                    type="button"
                    className="word-stage-context next"
                    disabled={!nextLine}
                    onClick={() => nextLine && onSelectWord({ lineIndex: cursor.lineIndex + 1, wordIndex: 0 })}
                >
                    <span>{language.nextLine}</span>
                    <strong>{nextLine ? lineText(nextLine) : "—"}</strong>
                </button>
            </div>

            {lineStartMs !== undefined && lineEndMs !== undefined && lineEndMs > lineStartMs && (
                <div className="word-stage-lane-wrap">
                    <span>{language.timingLane}</span>
                    <div
                        ref={laneRef}
                        className="word-stage-lane"
                        role="slider"
                        tabIndex={0}
                        aria-label={language.timingLane}
                        aria-valuemin={lineStartMs}
                        aria-valuemax={lineEndMs}
                        aria-valuenow={Math.max(
                            lineStartMs,
                            Math.min(lineEndMs, Math.round(audioRef.currentTime * 1000)),
                        )}
                        onPointerDown={(event) => {
                            if (event.pointerType === "mouse" && event.button !== 0) return;
                            const bounds = event.currentTarget.getBoundingClientRect();
                            const ratio = Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width));
                            onSeek(lineStartMs + ratio * (lineEndMs - lineStartMs));
                        }}
                        onKeyDown={(event) => {
                            const span = lineEndMs - lineStartMs;
                            const step = Math.max(50, Math.round(span * 0.05));
                            const currentMs = Math.max(
                                lineStartMs,
                                Math.min(lineEndMs, Math.round(audioRef.currentTime * 1000)),
                            );
                            if (event.key === "ArrowLeft" || event.key === "ArrowDown") {
                                event.preventDefault();
                                onSeek(Math.max(lineStartMs, currentMs - step));
                            } else if (event.key === "ArrowRight" || event.key === "ArrowUp") {
                                event.preventDefault();
                                onSeek(Math.min(lineEndMs, currentMs + step));
                            } else if (event.key === "Home") {
                                event.preventDefault();
                                onSeek(lineStartMs);
                            } else if (event.key === "End") {
                                event.preventDefault();
                                onSeek(lineEndMs);
                            }
                        }}
                    >
                        {line.words.map((candidate, wordIndex) => {
                            if (candidate.startMs === undefined) return null;
                            const candidateEnd = candidate.endMs
                                ?? line.words.slice(wordIndex + 1).find((item) => item.startMs !== undefined)?.startMs
                                ?? lineEndMs;
                            const left = (candidate.startMs - lineStartMs) / (lineEndMs - lineStartMs) * 100;
                            const width = Math.max(
                                0.35,
                                (candidateEnd - candidate.startMs) / (lineEndMs - lineStartMs) * 100,
                            );
                            return (
                                <i
                                    key={wordIndex}
                                    className={`${wordIndex === cursor.wordIndex ? "selected" : ""}${
                                        playbackWords.some((playing) =>
                                                playing.lineIndex === cursor.lineIndex
                                                && playing.wordIndex === wordIndex
                                            )
                                            ? " playing"
                                            : ""
                                    }`}
                                    style={{ left: `${left}%`, width: `${width}%` }}
                                />
                            );
                        })}
                        <em ref={playheadRef} aria-hidden="true" />
                        <time className="start">{formatLrcTimestamp(lineStartMs, fixed).slice(1, -1)}</time>
                        <time className="end">{formatLrcTimestamp(lineEndMs, fixed).slice(1, -1)}</time>
                    </div>
                </div>
            )}
            {(lineStartMs === undefined || lineEndMs === undefined || lineEndMs <= lineStartMs) && (
                <div className="word-stage-lane-wrap" aria-hidden="true">
                    <span>{language.timingLane}</span>
                    <div className="word-stage-lane" />
                </div>
            )}

            <div className="word-stage-focus" aria-live="polite">
                <button
                    type="button"
                    className="word-stage-nav"
                    onClick={onPrevious}
                    aria-label={language.previousWord}
                >
                    <ArrowLeftSVG />
                </button>
                <div className="word-stage-current" key={`${cursor.lineIndex}-${cursor.wordIndex}`}>
                    <span>{cursor.end ? language.wordEnd : language.currentWord}</span>
                    <strong>{displayWord}</strong>
                    <time>
                        {selectedStart}
                        <i>→</i>
                        {selectedEnd}
                    </time>
                </div>
                <button type="button" className="word-stage-nav" onClick={onNext} aria-label={language.nextWord}>
                    <ArrowRightSVG />
                </button>
            </div>

            <div className="word-stage-actions">
                <button
                    type="button"
                    className="word-stage-secondary"
                    disabled={word.startMs === undefined || !mediaReady}
                    onClick={onPreviewWord}
                >
                    <PlaySVG />
                    <span>{language.previewWord}</span>
                </button>
                {captureMode === "tap"
                    ? (
                        <div className="word-stage-rhythm" role="group" aria-label={language.captureMode}>
                            <button
                                type="button"
                                className="word-stage-rhythm-edge"
                                disabled={!mediaReady}
                                onClick={onSyncStart}
                            >
                                <span>{language.syncStart}</span>
                                <kbd>F</kbd>
                            </button>
                            <button
                                type="button"
                                className="word-stage-capture"
                                disabled={!mediaReady}
                                onClick={onStamp}
                            >
                                <span>{cursor.end ? language.captureWordEnd : language.syncContinuous}</span>
                                {syncShortcutLabel && <kbd>{syncShortcutLabel}</kbd>}
                            </button>
                            <button
                                type="button"
                                className="word-stage-rhythm-edge"
                                disabled={!mediaReady || word.startMs === undefined}
                                onClick={onSyncEnd}
                            >
                                <span>{language.syncEnd}</span>
                                <kbd>E</kbd>
                            </button>
                        </div>
                    )
                    : (
                        <button
                            type="button"
                            className={`word-stage-capture${isHolding ? " holding" : ""}${
                                captureMode === "waveform" ? " waveform-mode" : ""
                            }`}
                            disabled={!mediaReady || captureMode === "waveform"}
                            onPointerDown={(event) => {
                                if (captureMode !== "hold" || !mediaReady) return;
                                if (event.pointerType === "mouse" && event.button !== 0) return;
                                event.preventDefault();
                                event.currentTarget.setPointerCapture(event.pointerId);
                                onHoldStart();
                            }}
                            onPointerUp={(event) => {
                                if (captureMode !== "hold") return;
                                event.preventDefault();
                                if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                                    event.currentTarget.releasePointerCapture(event.pointerId);
                                }
                                onHoldEnd();
                            }}
                            onPointerCancel={() => captureMode === "hold" && onHoldCancel()}
                        >
                            <span>
                                {captureMode === "waveform"
                                    ? language.waveformCaptureButton
                                    : (isHolding ? language.releaseWord : language.holdWord)}
                            </span>
                            {syncShortcutLabel && captureMode !== "waveform" && <kbd>{syncShortcutLabel}</kbd>}
                        </button>
                    )}
                <button
                    type="button"
                    className="word-stage-secondary"
                    disabled={line.startMs === undefined || !mediaReady}
                    onClick={onPreviewLine}
                >
                    <Replay5sSVG />
                    <span>{language.replayLine}</span>
                </button>
                <button
                    type="button"
                    className="word-stage-delete"
                    disabled={word.startMs === undefined}
                    onClick={onDeleteTime}
                >
                    {language.deleteWordTime}
                </button>
            </div>
            <div className="word-stage-shortcuts">
                {shortcuts.filter((shortcut) => shortcut.key).map((shortcut) => (
                    <span key={shortcut.label}>
                        <kbd>{shortcut.key}</kbd>
                        {shortcut.label}
                    </span>
                ))}
            </div>
            <div className="word-stage-draft-actions">
                <button type="button" onClick={onNextUntimed}>
                    {language.nextUntimed}
                </button>
                <button type="button" onClick={onRestartFromWord}>
                    {language.restartFromWord}
                </button>
                <button
                    type="button"
                    disabled={lineStartMs === undefined || lineEndMs === undefined || lineEndMs <= lineStartMs}
                    onClick={() =>
                        lineStartMs !== undefined
                        && lineEndMs !== undefined
                        && onDistributeLine(lineStartMs, lineEndMs)}
                >
                    {language.distributeLine}
                </button>
                <span>{language.draftTimingHint}</span>
            </div>
        </section>
    );
};
