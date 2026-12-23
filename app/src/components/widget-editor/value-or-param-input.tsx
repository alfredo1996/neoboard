"use client";

import { CreatableCombobox, Input } from "@neoboard/components";

interface ValueOrParamInputProps {
  parameterRef: string | undefined;
  onParamRefChange: (ref: string | undefined) => void;
  value: string | number;
  /**
   * A literal was typed: the caller stores it and drops the parameter ref in
   * one update. Two updates would each start from the same stale rule (#2794).
   */
  onValueChange: (v: string | number) => void;
  parameterSuggestions: string[];
  inputType?: "text" | "number";
  placeholder?: string;
  id?: string;
}

/**
 * Smart input that auto-detects whether the user is entering a literal value
 * or a dashboard parameter reference. Shows parameter suggestions via a
 * combobox; selecting a suggestion sets parameterRef. Typing a literal value
 * clears parameterRef and sets value directly.
 */
export function ValueOrParamInput({
  parameterRef,
  onParamRefChange,
  value,
  onValueChange,
  parameterSuggestions,
  inputType = "number",
  placeholder = "0",
  id,
}: ValueOrParamInputProps) {
  // When there are parameter suggestions, show a combobox that allows
  // both selecting a parameter and typing a literal value.
  if (parameterSuggestions.length > 0) {
    const displayValue =
      parameterRef !== undefined ? parameterRef : String(value);
    return (
      <CreatableCombobox
        id={id}
        suggestions={parameterSuggestions}
        value={displayValue}
        onChange={(v) => {
          if (parameterSuggestions.includes(v)) {
            // User selected a known parameter
            onParamRefChange(v);
          } else {
            // User typed a literal value. Only a number that reads back as
            // typed becomes one: half a number or half a parameter name stays
            // text, which numeric rules ignore (#2794).
            const n = Number(v);
            onValueChange(inputType === "number" && String(n) === v ? n : v);
          }
        }}
        placeholder={placeholder}
      />
    );
  }

  // No parameter suggestions — plain input
  return (
    <Input
      id={id}
      type={inputType}
      value={parameterRef !== undefined ? parameterRef : value}
      onChange={(e) => {
        onValueChange(
          inputType === "number" ? Number(e.target.value) : e.target.value,
        );
      }}
      placeholder={placeholder}
    />
  );
}
