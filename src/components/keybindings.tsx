import { useCallback, useContext, useEffect, useMemo, useState } from "react";
import { defaultKeyBindings } from "../utils/default-keybindings.js";
import { InputAction, inputActions } from "../utils/input-action.js";
import {
    cloneKeyBindings,
    findKeyBindingConflicts,
    formatKeyBinding,
    type KeyBinding,
    type KeyBindings,
} from "../utils/keybindings.js";
import { appContext } from "./app.context.js";
import { toastPubSub } from "./toast.js";
import "./keybindings.css";

const actionLabelKey: Record<InputAction, keyof Language["keybindings"]["actions"]> = {
    [InputAction.Sync]: "sync",
    [InputAction.DeleteTime]: "deleteTime",
    [InputAction.ResetOffset]: "resetOffset",
    [InputAction.DecreaseOffset]: "decreaseOffset",
    [InputAction.IncreaseOffset]: "increaseOffset",
    [InputAction.PrevLine]: "prevLine",
    [InputAction.NextLine]: "nextLine",
    [InputAction.FirstLine]: "firstLine",
    [InputAction.LastLine]: "lastLine",
    [InputAction.PageUp]: "pageUp",
    [InputAction.PageDown]: "pageDown",
    [InputAction.SeekBackward]: "seekBackward",
    [InputAction.SeekForward]: "seekForward",
    [InputAction.ResetRate]: "resetRate",
    [InputAction.IncreaseRate]: "increaseRate",
    [InputAction.DecreaseRate]: "decreaseRate",
    [InputAction.TogglePlay]: "togglePlay",
    [InputAction.ShowHelp]: "showHelp",
};

const modifierCodes = new Set([
    "AltLeft",
    "AltRight",
    "ControlLeft",
    "ControlRight",
    "MetaLeft",
    "MetaRight",
    "ShiftLeft",
    "ShiftRight",
]);

export const KeyBindingsPage: React.FC = () => {
    const { lang, prefDispatch, prefState } = useContext(appContext);
    const [draft, setDraft] = useState<KeyBindings>(() => cloneKeyBindings(prefState.keyBindings));
    const [recording, setRecording] = useState<InputAction | null>(null);

    useEffect(() => {
        setDraft(cloneKeyBindings(prefState.keyBindings));
    }, [prefState.keyBindings]);

    useEffect(() => {
        if (recording === null) {
            return;
        }

        const onKeyDown = (ev: KeyboardEvent): void => {
            if (ev.isComposing || ev.keyCode === 229) {
                return;
            }
            ev.preventDefault();
            ev.stopImmediatePropagation();

            if (ev.code === "Escape") {
                setRecording(null);
                return;
            }
            if (modifierCodes.has(ev.code)) {
                return;
            }
            if (ev.key === "Dead" || ev.key === "Unidentified" || (!ev.code && !ev.key)) {
                return;
            }

            const binding: KeyBinding = {
                code: ev.code || undefined,
                key: ev.code ? undefined : ev.key,
                ctrlKey: ev.ctrlKey || ev.metaKey,
                altKey: ev.altKey,
                shiftKey: ev.shiftKey,
            };

            setDraft((current) => {
                const existing = current[recording];
                const serialized = JSON.stringify(binding);
                if (existing.some((item) => JSON.stringify(item) === serialized)) {
                    return current;
                }
                return { ...current, [recording]: [...existing, binding] };
            });
            setRecording(null);
        };

        window.addEventListener("keydown", onKeyDown, true);
        return () => window.removeEventListener("keydown", onKeyDown, true);
    }, [recording]);

    const conflicts = useMemo(() => findKeyBindingConflicts(draft), [draft]);
    const conflictActionSet = useMemo(() => {
        const set = new Set<InputAction>();
        for (const conflict of conflicts) {
            set.add(conflict.first);
            set.add(conflict.second);
        }
        return set;
    }, [conflicts]);
    const conflictBindingSet = useMemo(
        () => new Set(conflicts.map((conflict) => conflict.binding)),
        [conflicts],
    );
    const hasUnsavedChanges = useMemo(
        () => JSON.stringify(draft) !== JSON.stringify(prefState.keyBindings),
        [draft, prefState.keyBindings],
    );

    const removeBinding = useCallback((action: InputAction, index: number) => {
        setDraft((current) => ({
            ...current,
            [action]: current[action].filter((_, bindingIndex) => bindingIndex !== index),
        }));
    }, []);

    const restoreDefaults = useCallback(() => {
        setDraft(cloneKeyBindings(defaultKeyBindings));
        setRecording(null);
        toastPubSub.pub({ type: "info", text: lang.keybindings.resetSuccess });
    }, [lang.keybindings.resetSuccess]);

    const save = useCallback(() => {
        const nextConflicts = findKeyBindingConflicts(draft);
        if (nextConflicts.length > 0) {
            toastPubSub.pub({
                type: "warning",
                text: lang.keybindings.conflictError.replace("%d", nextConflicts.length.toString()),
            });
            return;
        }

        prefDispatch({ type: "keyBindings", payload: cloneKeyBindings(draft) });
        toastPubSub.pub({ type: "success", text: lang.keybindings.saveSuccess });
    }, [draft, lang.keybindings.conflictError, lang.keybindings.saveSuccess, prefDispatch]);

    return (
        <section className="keybindings-page">
            <header className="keybindings-heading">
                <div className="keybindings-title-group">
                    <h1>{lang.keybindings.title}</h1>
                    {hasUnsavedChanges && (
                        <span className="keybindings-dirty-badge">{lang.keybindings.unsavedChanges}</span>
                    )}
                    {recording !== null && (
                        <span className="keybindings-recording-hint">{lang.keybindings.pressEscToCancel}</span>
                    )}
                </div>
                <div className="keybindings-actions">
                    <button className="button keybindings-reset-button" type="button" onClick={restoreDefaults}>
                        {lang.keybindings.resetToDefaults}
                    </button>
                    <button
                        className="button"
                        type="button"
                        onClick={save}
                        disabled={conflicts.length > 0 || !hasUnsavedChanges}
                    >
                        {lang.keybindings.save}
                    </button>
                </div>
            </header>

            {conflicts.length > 0 && (
                <div className="keybindings-conflicts" role="alert">
                    <strong>{lang.keybindings.conflictError.replace("%d", conflicts.length.toString())}</strong>
                    <ul>
                        {conflicts.map((conflict, index) => (
                            <li key={`${conflict.binding}-${conflict.first}-${conflict.second}-${index}`}>
                                <kbd>{conflict.binding}</kbd>
                                <span>
                                    {lang.keybindings.actions[actionLabelKey[conflict.first]]}
                                    {" ↔ "}
                                    {lang.keybindings.actions[actionLabelKey[conflict.second]]}
                                </span>
                            </li>
                        ))}
                    </ul>
                </div>
            )}

            <ul className="keybindings-list">
                {inputActions.map((action) => {
                    const rowHasConflict = conflictActionSet.has(action);
                    const isRecordingRow = recording === action;
                    const labelKey = actionLabelKey[action];
                    const description = lang.keybindings.actionDescriptions[labelKey];
                    return (
                        <li
                            key={action}
                            className={`keybinding-row${rowHasConflict ? " is-conflict" : ""}${
                                isRecordingRow ? " is-recording" : ""
                            }`}
                            title={description}
                        >
                            <span className="keybinding-description">
                                <span>{lang.keybindings.actions[labelKey]}</span>
                                <span className="keybinding-help-dot" aria-hidden="true">?</span>
                                <span className="keybinding-tooltip" role="tooltip">
                                    {description}
                                </span>
                            </span>
                            <div className="keybinding-values">
                                {draft[action].length === 0 && (
                                    <span className="keybinding-empty">{lang.keybindings.noBinding}</span>
                                )}
                                {draft[action].map((binding, index) => {
                                    const formatted = formatKeyBinding(binding);
                                    const chipConflict = rowHasConflict && conflictBindingSet.has(formatted);
                                    return (
                                        <span
                                            className={`keybinding-chip${chipConflict ? " is-conflict" : ""}`}
                                            key={`${formatted}-${index}`}
                                        >
                                            <kbd>{formatted}</kbd>
                                            <button
                                                type="button"
                                                aria-label={`${lang.keybindings.remove} ${formatted}`}
                                                onClick={() => removeBinding(action, index)}
                                            >
                                                ×
                                            </button>
                                        </span>
                                    );
                                })}
                            </div>
                            <button
                                className={`keybinding-record button${isRecordingRow ? " is-active" : ""}`}
                                type="button"
                                aria-pressed={isRecordingRow}
                                onClick={() => setRecording(isRecordingRow ? null : action)}
                            >
                                {isRecordingRow ? lang.keybindings.recording : lang.keybindings.record}
                            </button>
                        </li>
                    );
                })}
            </ul>

            <section className="keybindings-rhythm-section" aria-labelledby="keybindings-rhythm-title">
                <header className="keybindings-rhythm-header">
                    <h2 id="keybindings-rhythm-title">{lang.keybindings.wordRhythmTitle}</h2>
                    <p>{lang.keybindings.wordRhythmHint}</p>
                </header>
                <ul className="keybindings-list">
                    {Object.entries(lang.keybindings.wordRhythmActions).map(([key, item]) => (
                        <li key={key} className="keybinding-row keybinding-row-readonly" title={item.description}>
                            <span className="keybinding-description">
                                <span>{item.label}</span>
                                <span className="keybinding-help-dot" aria-hidden="true">?</span>
                                <span className="keybinding-tooltip" role="tooltip">
                                    {item.description}
                                </span>
                            </span>
                            <div className="keybinding-values">
                                {item.keys.map((kbd) => (
                                    <span className="keybinding-chip" key={kbd}>
                                        <kbd>{kbd}</kbd>
                                    </span>
                                ))}
                            </div>
                        </li>
                    ))}
                </ul>
            </section>
        </section>
    );
};
