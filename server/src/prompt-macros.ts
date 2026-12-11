import {
  formatClockTime,
  formatTodos,
  type Card,
  type Preset,
  type Todo,
} from '@simplebot/shared';

export type PromptExpander = (source: string, maxLength?: number) => string;

/** Generous default ceiling so nested prompt macros cannot allocate unboundedly. */
const MAX_EXPANDED_CHARS = 256_000;

const MACRO_PATTERN =
  /<(?:char|bot|user)>|\{\{\s*(?:(getvar(?:::|\s+)|hasvar::)([^}]+)|([a-z_]+))\s*\}\}/giu;

/** Transcript labels for the persona and bot; equal names keep their roles. */
export function speakerNames(names: { user: string; bot: string }): {
  user: string;
  bot: string;
} {
  return names.user === names.bot
    ? { user: `${names.user} (persona)`, bot: `${names.bot} (bot)` }
    : names;
}

/** One tagged prompt block, or nothing when its source is blank. */
export function taggedBlock(tag: string, source: string): string {
  return source.trim() === '' ? '' : `<${tag}>\n${source}\n</${tag}>`;
}

export function formatElapsedDuration(seconds: number): string {
  const wholeSeconds = Math.max(0, Math.floor(seconds));
  if (wholeSeconds < 60) return `${String(wholeSeconds)}s`;
  const minutes = Math.floor(wholeSeconds / 60);
  if (minutes < 60) return `${String(minutes)}m ${String(wholeSeconds % 60)}s`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${String(hours)}h ${String(minutes % 60)}m`;
  const days = Math.floor(hours / 24);
  return `${String(days)}d ${String(hours % 24)}h`;
}

/** One deterministic macro snapshot shared by chat and summarization. */
export function createPromptExpander(input: {
  card: Card;
  persona: Preset['persona'];
  model: string;
  now: Date;
  timezone: string;
  previousUserMessageAt: string | null;
  variables: Readonly<Record<string, string>>;
  todos: readonly Todo[];
}): PromptExpander {
  const variables = new Map(Object.entries(input.variables));
  const idleDuration = formatIdleDuration(input);
  const plain = new Map<string, string>(
    Object.entries({
      char: input.card.name,
      user: input.persona.name,
      model: input.model,
      date: new Intl.DateTimeFormat('en-US', {
        dateStyle: 'long',
        timeZone: input.timezone,
      }).format(input.now),
      time: formatClockTime(input.now, input.timezone, '24'),
      weekday: new Intl.DateTimeFormat('en-US', {
        weekday: 'long',
        timeZone: input.timezone,
      }).format(input.now),
      idleduration: idleDuration,
      idle_duration: idleDuration,
      isotime: input.now.toISOString().slice(11, 19),
      isodate: input.now.toISOString().slice(0, 10),
      todos: formatTodos(input.todos, input.timezone, input.now),
      listvars: [...variables]
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([name, value]) => `${name}: ${value}`)
        .join('\n'),
    }),
  );
  const authoredFields = new Map<string, string>(
    Object.entries({
      persona: input.persona.description,
      description: input.card.description,
      personality: input.card.personality,
      scenario: input.card.scenario,
      mesexamplesraw: input.card.mes_example,
    }),
  );

  const expandPlain = (source: string, maxLength = Infinity): string =>
    expandBounded(
      source,
      (match, operation, argument, macro, remaining) => {
        if (argument !== undefined) {
          const name = argument.trim();
          return operation?.toLowerCase() === 'hasvar::'
            ? String(variables.has(name))
            : (variables.get(name) ?? '').slice(0, remaining);
        }
        if (macro !== undefined) {
          const value = plain.get(macro.toLowerCase());
          return value === undefined ? match : value.slice(0, remaining);
        }
        return (
          match.toLowerCase() === '<user>'
            ? input.persona.name
            : input.card.name
        ).slice(0, remaining);
      },
      maxLength,
    );

  return (source, maxLength = MAX_EXPANDED_CHARS) =>
    expandBounded(
      source,
      (match, operation, argument, macro, remaining) => {
        if (argument !== undefined) {
          const name = argument.trim();
          if (operation?.toLowerCase() === 'hasvar::')
            return String(variables.has(name));
          const value = variables.get(name);
          return value === undefined ? '' : expandPlain(value, remaining);
        }
        if (macro !== undefined) {
          const key = macro.toLowerCase();
          const field = authoredFields.get(key);
          if (field !== undefined) return expandPlain(field, remaining);
          const value = plain.get(key);
          return value === undefined ? match : value.slice(0, remaining);
        }
        return (
          match.toLowerCase() === '<user>'
            ? input.persona.name
            : input.card.name
        ).slice(0, remaining);
      },
      maxLength,
    );
}

function expandBounded(
  source: string,
  resolve: (
    match: string,
    operation: string | undefined,
    argument: string | undefined,
    macro: string | undefined,
    remaining: number,
  ) => string,
  maxLength: number,
): string {
  if (maxLength <= 0 || source.length === 0) return '';
  const pattern = new RegExp(MACRO_PATTERN.source, MACRO_PATTERN.flags);
  let output = '';
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source)) !== null) {
    if (match.index > lastIndex) {
      output += source.slice(lastIndex, match.index);
      if (output.length >= maxLength) return output.slice(0, maxLength);
    }
    output += resolve(
      match[0],
      match[1],
      match[2],
      match[3],
      maxLength - output.length,
    );
    if (output.length >= maxLength) return output.slice(0, maxLength);
    lastIndex = pattern.lastIndex;
  }
  if (lastIndex < source.length) output += source.slice(lastIndex);
  return output.length > maxLength ? output.slice(0, maxLength) : output;
}

function formatIdleDuration(input: {
  now: Date;
  previousUserMessageAt: string | null;
}): string {
  if (input.previousUserMessageAt === null) return formatElapsedDuration(0);
  return formatElapsedDuration(
    (input.now.getTime() - Date.parse(input.previousUserMessageAt)) / 1_000,
  );
}
