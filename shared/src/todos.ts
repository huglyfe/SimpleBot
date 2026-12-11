import { z } from 'zod';
import { formatClockTime, localDateTime, type ClockFormat } from './time.js';

// Like variables, current to-dos have fixed bounds and no archive.
export const MAX_TODOS = 32;
export const TODO_TITLE_MAX = 200;
export const TODO_NOTE_MAX = 2_000;

const fields = {
  title: z.string().trim().min(1).max(TODO_TITLE_MAX),
  due: z.iso
    .datetime({ local: true, precision: -1 })
    .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/u)
    .nullable(),
  note: z.string().max(TODO_NOTE_MAX),
};

export const todoCreateSchema = z.strictObject({
  ...fields,
  due: fields.due.default(null),
  note: fields.note.default(''),
});
export const todoSchema = z.strictObject({ id: z.uuid(), ...fields });
export const todoUpdateSchema = z
  .strictObject({
    id: z.uuid(),
    title: fields.title.optional(),
    due: fields.due.optional(),
    note: fields.note.optional(),
  })
  .refine((value) => Object.keys(value).length > 1, 'Supply a change');

export const todoCloseSchema = z.strictObject({ id: z.uuid() });

export type Todo = z.infer<typeof todoSchema>;
export type TodoCreate = z.infer<typeof todoCreateSchema>;
export type TodoUpdate = z.infer<typeof todoUpdateSchema>;

/**
 * `due tomorrow, 2026-10-23 15:45`: a civil time in the application timezone,
 * never a UTC instant. The engine always uses 24-hour time; the 12-hour form is
 * a WebUI display preference.
 */
export function formatTodoDue(
  due: string,
  timezone: string,
  now: Date,
  clockFormat: ClockFormat = '24',
): string {
  const localNow = localDateTime(now, timezone);
  const date = due.slice(0, 10);
  const days = Math.round(
    (Date.parse(date) - Date.parse(localNow.slice(0, 10))) / 86_400_000,
  );
  const relative =
    due < localNow
      ? days < 0
        ? `${String(-days)} ${days === -1 ? 'day' : 'days'} overdue`
        : 'overdue'
      : days === 0
        ? 'due today'
        : days === 1
          ? 'due tomorrow'
          : `due in ${String(days)} days`;
  // UTC here formats the authored clock fields without shifting them.
  return `${relative}, ${date} ${formatClockTime(new Date(`${due}Z`), 'UTC', clockFormat)}`;
}

/**
 * One plain line per to-do, `- Title (due …) [id]`, with any note indented
 * beneath; empty text for an empty list. Shared by `{{todos}}` and the list
 * tool so the model sees one format.
 */
export function formatTodos(
  todos: readonly Todo[],
  timezone: string,
  now: Date,
): string {
  return todos
    .map((todo) => {
      const due =
        todo.due === null ? '' : ` (${formatTodoDue(todo.due, timezone, now)})`;
      const title = todo.title.replaceAll(/\s+/gu, ' ');
      const note = todo.note.trim().replaceAll(/\r\n?/gu, '\n');
      return `- ${title}${due} [${todo.id}]${note === '' ? '' : `\n${note.replaceAll(/^/gmu, '  ')}`}`;
    })
    .join('\n');
}
