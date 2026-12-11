# Prompt macros

SimpleBot expands one small deterministic macro set in bot and preset text and in Memory-server recall results. Ordinary generation and summarization use the same immutable snapshot.

## Supported macros

- `{{char}}` — bot name
- `{{user}}` — preset persona name
- `{{model}}` — selected model ID
- `{{date}}` — local date in the configured application timezone
- `{{time}}` — local 24-hour time (`15:45`) in the configured application timezone
- `{{weekday}}` — local weekday in the configured application timezone
- `{{isodate}}` — UTC date for the attempt
- `{{isotime}}` — UTC time for the attempt
- `{{idleDuration}}` — time since the preceding canonical user message
- `{{getvar::name}}` or `{{getvar name}}` — one accepted session variable, or empty text if absent
- `{{hasvar::name}}` — `true` if the variable exists, including an empty value, otherwise `false`
- `{{persona}}` — selected persona description
- `{{description}}`, `{{personality}}`, `{{scenario}}` — the corresponding character card text
- `{{mesExamplesRaw}}` — the card’s raw dialogue examples, including line breaks and speaker markers
- `{{todos}}` — current accepted to-dos as `- Title (due tomorrow, 2026-10-23 15:45) [id]` lines, with any note indented beneath; empty text when the list is empty
- `{{listvars}}` — all accepted session variables as sorted `name: value` lines

Macros inside inserted variable values and card fields expand once in the same snapshot without recursing. Recalled Memory text is expanded against that same snapshot, so imported World Info entries can use `{{char}}`, `{{user}}`, `{{idleDuration}}`, `{{todos}}`, and the rest; this applies to retained conversation text too, which resolves against the recalling session. A Memory server can therefore surface any value these macros expose. Each expanded prompt field stops at 256,000 characters; recalled Memory stops at 12,000. Missing fields expand to empty text. Macro names are case-insensitive. `{{idle_duration}}` is retained as an alias for imported bot text. Unknown macros remain visible instead of being partially evaluated.

Idle duration uses the two largest useful adjacent units: seconds, minutes and seconds, hours and minutes, or days and hours. With no preceding user message it expands to `0s`. The `system__idle_time` tool returns the same format.

## Invariants

- Expansion reads one attempt snapshot and never writes state.
- Stored transcript and prior summary text remain verbatim.
- Swipes and later attempts assemble again from current accepted state.
- Clock macros above the live tail can invalidate a provider prompt cache; authors can place changing values in the Character note or post-history instruction when that matters.

`{{todos}}` uses the attempt’s fixed clock and application timezone. An item becomes overdue when that local clock passes its saved minute. Place it in post-history to keep goals visible without engine-injected reminders; pending changes appear only after acceptance in a later assembly.

Only the macros listed here are supported. Expansion is stateless and does not execute scripts or random expressions.

Character cards resolve `{{original}}` in System and Post-history overrides to the corresponding preset prompt. V3 `nickname`, when nonblank, supplies `{{char}}`, `<char>`, and `<bot>` substitutions; `<user>` uses the preset persona name. Unknown macros remain literal.
