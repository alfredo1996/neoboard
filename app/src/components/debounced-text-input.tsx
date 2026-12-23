"use client";

import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import {
  TextInputParameter,
  type TextInputParameterProps,
} from "@neoboard/components";

export interface DebouncedTextInputHandle {
  /** Flush any pending debounced value immediately. */
  flush: () => void;
  /** Drop a pending draft and show the value again. */
  cancel: () => void;
}

/**
 * Thin wrapper around TextInputParameter that debounces the onChange callback
 * by 200 ms so that rapid keystrokes don't flood the parameter store.
 *
 * Exposes a `flush()` imperative handle so the parent form can flush
 * pending edits before reading values on submit.
 */
export const DebouncedTextInput = forwardRef<
  DebouncedTextInputHandle,
  TextInputParameterProps
>(function DebouncedTextInput({ value, onChange, ...inputProps }, ref) {
  const [draft, setDraft] = useState(value);
  const onChangeRef = useRef(onChange);
  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);
  const timerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const draftRef = useRef(draft);
  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);
  // Track the previous value prop to detect external (non-user) changes.
  const prevValueRef = useRef(value);

  useImperativeHandle(ref, () => ({
    flush() {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = undefined;
      }
      if (draftRef.current !== value) {
        onChangeRef.current(draftRef.current);
      }
    },
    cancel() {
      clearTimeout(timerRef.current);
      timerRef.current = undefined;
      setDraft(value);
    },
  }));

  // Sync draft when the external (store) value changes (e.g. form reset).
  useEffect(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    setDraft(value);
  }, [value]);

  // Fire onChange after 200 ms of inactivity.
  useEffect(() => {
    // If the value prop changed externally (e.g. resetOnSuccess), skip
    // creating a debounce timer — the draft/value mismatch is from the
    // external reset, not from user typing.
    if (prevValueRef.current !== value) {
      prevValueRef.current = value;
      return;
    }
    if (draft === value) return;
    timerRef.current = setTimeout(() => {
      onChangeRef.current(draft);
    }, 200);
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [draft, value]);

  return (
    <TextInputParameter
      {...inputProps}
      value={draft}
      onChange={(v) => setDraft(v ?? "")}
    />
  );
});
