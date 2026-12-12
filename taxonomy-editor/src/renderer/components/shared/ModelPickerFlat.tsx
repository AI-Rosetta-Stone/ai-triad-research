// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1515: the flat (one-select) mode of the shared model picker. The family + Refresh + Model picker (ModelPicker.tsx) is two
// steps; a few panels instead show ONE select over every backend's models, each option labelled "<label> (<backend>)". They
// each built that list by hand. This leaf holds the list builder and the select. It is its own module, like ModelPickerOllama,
// because importing ModelPicker.tsx pulls the bridge and the settings slice into every caller's tests; this one imports nothing.
//
// The registry is passed in, not read here: callers already import MODELS_BY_BACKEND, and a test that swaps it keeps working.
// `modelFilter` is the CALLER's predicate over the option as it is displayed (the label already carries the "(backend)" suffix).
// Picking models by id text is the caller's choice (ClarificationPanel); the registry rule is tracked on t/2105.

export interface FlatModelOption {
  value: string;
  /** "<registry label> (<backend>)", as shown. */
  label: string;
  backend: string;
}

type RegistryModels = Readonly<Record<string, ReadonlyArray<{ value: string; label: string }>>>;

/** Every backend's models in registry order, labelled "<label> (<backend>)"; with `modelFilter`, only the options it accepts. */
export function flatModelOptions(modelsByBackend: RegistryModels, modelFilter?: (option: FlatModelOption) => boolean): FlatModelOption[] {
  const all = Object.entries(modelsByBackend).flatMap(([backend, models]) =>
    models.map((m) => ({ value: m.value, label: `${m.label} (${backend})`, backend })),
  );
  return modelFilter ? all.filter(modelFilter) : all;
}

export interface ModelPickerFlatProps {
  options: ReadonlyArray<{ value: string; label: string }>;
  value: string;
  onChange: (value: string) => void;
  className?: string;
}

/** One select over `options`; renders exactly `<select class value><option value>label</option>…</select>` and nothing else. */
export function ModelPickerFlat({ options, value, onChange, className }: ModelPickerFlatProps) {
  return (
    <select className={className} value={value} onChange={(e) => onChange(e.target.value)}>
      {options.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
    </select>
  );
}
