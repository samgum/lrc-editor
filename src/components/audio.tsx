import {
    lazy,
    Suspense,
    useCallback,
    useContext,
    useEffect,
    useMemo,
    useRef,
    useState,
    useSyncExternalStore,
} from "react";
import {
    AudioActionType,
    audioRef,
    type AudioState,
    audioStatePubSub,
    currentTimePubSub,
} from "../utils/audiomodule.js";
import { formatTimeTag } from "../utils/lrc-format.js";
import { subscribeWaveformTiming, waveformTimingActive } from "../utils/waveform-timing.js";
import { appContext } from "./app.context.js";
import { loadAudioDialogRef } from "./loadaudio.js";
import { Forward5sSVG, LoadAudioSVG, PauseSVG, PlaySVG, Replay5sSVG } from "./svg.js";

const LazyWaveform = lazy(async () => import("./waveform.js").then(({ Waveform }) => ({ default: Waveform })));

interface ISliderProps {
    min: number;
    max: number;
    step?: string | number;
    value: number;
    onInput: (event: React.ChangeEvent<HTMLInputElement>) => void;
    className: string;
    label: string;
}

const Slider: React.FC<ISliderProps> = ({ min, max, step, value, onInput, className, label }) => {
    const total = max - min || 1;
    const percent = (value - min) / total;

    return (
        <div className={`slider ${className}-slider`}>
            <progress value={percent} />
            <input
                type="range"
                className={className}
                aria-label={label}
                min={min}
                max={max}
                step={step}
                value={value}
                onChange={onInput}
            />
        </div>
    );
};

const TimeLine: React.FC<{ duration: number; paused: boolean }> = ({ duration, paused }) => {
    const self = useRef(Symbol(TimeLine.name));
    const [currentTime, setCurrentTime] = useState(audioRef.currentTime);
    const [rate, setRate] = useState(audioRef.playbackRate);
    const [waveformSource, setWaveformSource] = useState(() => audioRef.duration > 0 ? audioRef.src : "");
    const [waveformFailed, setWaveformFailed] = useState(false);
    const dedicatedWordWaveform = useSyncExternalStore(
        subscribeWaveformTiming,
        waveformTimingActive,
        waveformTimingActive,
    );

    useEffect(() => {
        return audioStatePubSub.sub(self.current, (data) => {
            switch (data.type) {
                case AudioActionType.rateChange: {
                    setRate(data.payload);
                    break;
                }
                case AudioActionType.getDuration: {
                    setWaveformSource(data.payload > 0 ? audioRef.src : "");
                    setWaveformFailed(false);
                    if (data.payload === 0) setCurrentTime(0);
                    break;
                }
            }
        });
    }, []);

    useEffect(() => {
        if (paused) {
            // update the value once when paused to reflect the exact time
            setCurrentTime(audioRef.currentTime);
            // paused but user changing the time
            return currentTimePubSub.sub(self.current, (data) => {
                setCurrentTime(data);
            });
        } else {
            const id = setInterval(() => {
                setCurrentTime(audioRef.currentTime);
            }, 100 / rate); // redraw the waveform cursor faster

            return (): void => {
                clearInterval(id);
            };
        }
    }, [paused, rate]);

    const rafId = useRef(0);
    useEffect(() => () => {
        if (rafId.current) cancelAnimationFrame(rafId.current);
    }, []);

    const onInput = useCallback((ev: React.ChangeEvent<HTMLInputElement>) => {
        if (rafId.current) {
            cancelAnimationFrame(rafId.current);
        }

        const value = ev.target.value;

        rafId.current = requestAnimationFrame(() => {
            const time = Number.parseFloat(value);
            if (!Number.isFinite(time)) return;
            setCurrentTime(time);
            audioRef.currentTime = time;
            currentTimePubSub.pub(audioRef.currentTime);
        });
    }, []);

    const onSeek = useCallback((time: number) => {
        if (rafId.current) {
            cancelAnimationFrame(rafId.current);
        }

        rafId.current = requestAnimationFrame(() => {
            setCurrentTime(time);
            audioRef.currentTime = time;
            currentTimePubSub.pub(audioRef.currentTime);
        });
    }, []);

    const { prefState, lang } = useContext(appContext);

    const showWaveform = prefState.showWaveform && Boolean(waveformSource) && !waveformFailed
        && !dedicatedWordWaveform;

    const fixed = showWaveform ? prefState.fixed : 0;

    const durationTimeTag = useMemo(() => {
        return duration > 0 ? " / " + formatTimeTag(duration, fixed, false) : false;
    }, [duration, fixed]);

    const onWaveformUnavailable = useCallback(() => setWaveformFailed(true), []);

    return (
        <>
            <time>
                {formatTimeTag(currentTime, fixed, false)}
                {durationTimeTag}
            </time>
            {showWaveform
                ? (
                    <div className="slider waveform-container">
                        <Suspense fallback={null}>
                            <LazyWaveform
                                source={waveformSource}
                                themeColor={prefState.themeColor}
                                ariaLabel={lang.visual.playbackPosition}
                                onSeek={onSeek}
                                onUnavailable={onWaveformUnavailable}
                            />
                        </Suspense>
                    </div>
                )
                : (
                    <Slider
                        label={lang.visual.playbackPosition}
                        min={0}
                        max={duration}
                        step={1}
                        value={Math.min(currentTime, duration || 0)}
                        className="timeline"
                        onInput={onInput}
                    />
                )}
        </>
    );
};

const RateSlider: React.FC<{ lang: Language }> = ({ lang }) => {
    const self = useRef(Symbol(RateSlider.name));

    const [playbackRate, setPlaybackRate] = useState(audioRef.playbackRate);

    useEffect(() => {
        return audioStatePubSub.sub(self.current, (data: AudioState) => {
            if (data.type === AudioActionType.rateChange) {
                setPlaybackRate(data.payload);
            }
        });
    }, []);

    // playbackRate: [1/e, e]
    // playbackRateSliderValue: [-1, 1]
    // playbackRateSliderValue === ln(playbackRate)
    // playbackRate === exp(playbackRateSliderValue)

    const playbackRateSliderValue = useMemo(() => {
        return Math.log(playbackRate);
    }, [playbackRate]);

    const onPlaybackRateChange = useCallback((ev: React.ChangeEvent<HTMLInputElement>) => {
        const value = Math.exp(Number.parseFloat(ev.target.value));
        setPlaybackRate(value);
        audioRef.playbackRate = value;
    }, []);

    const onPlaybackRateReset = useCallback(() => {
        audioRef.playbackRate = 1;
    }, []);

    return (
        <>
            <button
                type="button"
                className="ripple glow"
                title={lang.audio.resetRate}
                aria-label={`${lang.audio.resetRate}: ${playbackRate.toFixed(2)}x`}
                onClick={onPlaybackRateReset}
            >
                {"X "}
                {playbackRate.toFixed(2)}
            </button>

            <Slider
                label={lang.visual.playbackSpeed}
                className="playbackrate"
                min={-1}
                max={1}
                step="any"
                value={playbackRateSliderValue}
                onInput={onPlaybackRateChange}
            />
        </>
    );
};

export const LrcAudio: React.FC<{ lang: Language }> = ({ lang }) => {
    const self = useRef(Symbol(LrcAudio.name));
    const { prefState } = useContext(appContext);

    const [paused, setPaused] = useState(audioRef.paused);

    const [duration, setDuration] = useState(audioRef.duration);

    useEffect(() => {
        return audioStatePubSub.sub(self.current, (data: AudioState) => {
            switch (data.type) {
                case AudioActionType.getDuration: {
                    setDuration(data.payload);
                    setPaused(audioRef.paused);
                    break;
                }
                case AudioActionType.pause: {
                    setPaused(data.payload);
                    break;
                }
            }
        });
    }, []);

    const onReplay5s = useCallback((ev: React.MouseEvent<HTMLButtonElement>) => {
        audioRef.step(ev, -prefState.seekStepMs / 1000);
    }, [prefState.seekStepMs]);

    const onForward5s = useCallback((ev: React.MouseEvent<HTMLButtonElement>) => {
        audioRef.step(ev, prefState.seekStepMs / 1000);
    }, [prefState.seekStepMs]);

    const onPlayPauseToggle = useCallback(() => {
        audioRef.toggle();
    }, []);

    const onLoadAudioButtonClick = useCallback(() => {
        loadAudioDialogRef.open();
    }, []);

    const replayLabel = lang.audio.replay5s.replace("5", (prefState.seekStepMs / 1000).toString());
    const forwardLabel = lang.audio.forward5s.replace("5", (prefState.seekStepMs / 1000).toString());
    const playPauseLabel = paused ? lang.audio.play : lang.audio.pause;

    return (
        <section className={"lrc-audio" + (paused ? "" : " playing")}>
            <button
                type="button"
                className="ripple glow loadaudio-button"
                title={lang.audio.loadAudio}
                aria-label={lang.audio.loadAudio}
                onClick={onLoadAudioButtonClick}
            >
                <LoadAudioSVG />
            </button>
            <button
                type="button"
                className="ripple glow"
                title={replayLabel}
                aria-label={replayLabel}
                onClick={onReplay5s}
                disabled={!duration}
            >
                <Replay5sSVG />
            </button>
            <button
                type="button"
                className="ripple glow"
                title={playPauseLabel}
                aria-label={playPauseLabel}
                disabled={!duration}
                onClick={onPlayPauseToggle}
            >
                {paused ? <PlaySVG /> : <PauseSVG />}
            </button>
            <button
                type="button"
                className="ripple glow"
                title={forwardLabel}
                aria-label={forwardLabel}
                onClick={onForward5s}
                disabled={!duration}
            >
                <Forward5sSVG />
            </button>

            <TimeLine duration={duration} paused={paused} />
            <RateSlider lang={lang} />
        </section>
    );
};
