import type {
  Context,
  Message,
  Model,
  Models,
  ModelsSimpleStreamOptions,
  Api,
  Usage,
} from '@earendil-works/pi-ai';
import { NO_RESPONSE, scheduledEventSource } from '@simplebot/shared';
import type {
  AttemptCommand,
  CommittedLeaf,
  StoredVariant,
} from '@simplebot/shared';

import type { Card, Preset } from '@simplebot/shared';
import type { AuthoredFiles } from './authored.js';
import type { AuthoredAttempt } from './authored-schemas.js';
import {
  type ActivatedCapabilities,
  type SelectedCapabilities,
  type SkillSnapshot,
} from './capabilities.js';
import { providerConnection } from './credentials.js';
import type { ContextPosition, Storage } from './storage.js';
import {
  buildAttemptTools,
  deepFreeze,
  type AttemptTool,
} from './assemble-tools.js';
import {
  createPromptExpander,
  speakerNames,
  taggedBlock,
  type PromptExpander,
} from './prompt-macros.js';
import { mcpToolName } from './mcp.js';

// `attempts.ts` and `runtime.ts` reach these through the assembly they already
// import; the definitions live with the tools they describe.
export type { AttemptEffect } from './assemble-tools.js';

/** A scheduled occurrence is engine-only and never crosses the client contract. */
export type EngineAttemptCommand =
  | AttemptCommand
  | {
      kind: 'scheduled';
      name: string;
      prompt: string;
      ranAt: string;
    };

export interface AttemptAssembly {
  readonly botSlug: string;
  readonly context: Context;
  readonly model: Model<Api>;
  readonly models: Models;
  readonly streamOptions: ModelsSimpleStreamOptions;
  readonly tools: readonly AttemptTool[];
  readonly memoryRetain: string | null;
  readonly memoryUserSource: string;
  /** Display names that label retained exchanges, as `{{user}}`/`{{char}}` expand. */
  readonly speakers: Readonly<{ user: string; bot: string }>;
  readonly limits: Readonly<{
    maxModelCalls: number;
    maxToolCalls: number;
    maxToolResultChars: number;
    maxToolResultCharsTotal: number;
  }>;
}

export interface AssembleAttemptOptions {
  sessionId: string;
  positionId: string;
  variantId: string;
  storage: Storage;
  authored: AuthoredFiles;
  capabilities: ActivatedCapabilities;
  models: Models;
  now: Date;
  signal?: AbortSignal;
}

export async function assembleAttempt(
  options: AssembleAttemptOptions,
): Promise<AttemptAssembly> {
  // Identity first, so the preset's own leaf cap can bound the snapshot read
  // rather than the snapshot having to guess it.
  const identity = options.storage.sessionIdentity(options.sessionId);
  if (identity === null) throw new Error('Session not found');
  const authored = await options.authored.readAttempt(
    identity.botSlug,
    identity.presetSlug,
  );
  const snapshot = options.storage.loadAttemptSnapshot(
    options.sessionId,
    options.positionId,
    options.variantId,
    authored.preset.context.activeLeafCap,
  );
  if (snapshot === null) throw new Error('The admitted target is unavailable');
  const {
    session,
    variables,
    todos,
    previousUserMessageAt,
    targetSource,
    targetAttachments,
  } = snapshot;
  const capabilities = options.capabilities.select(authored.bot.capabilities);
  const limits = authored.config.application;
  if (targetSource.length > limits.maxMessageChars) {
    throw new Error(
      `Message exceeds the ${String(limits.maxMessageChars)} character limit`,
    );
  }

  const configuredProvider =
    authored.config.providers[authored.preset.mainModel.provider];
  if (configuredProvider === undefined) {
    throw new Error(
      `Provider ${JSON.stringify(authored.preset.mainModel.provider)} is not configured`,
    );
  }
  const sourceModel = options.models.getModel(
    authored.preset.mainModel.provider,
    authored.preset.mainModel.model,
  );
  if (sourceModel === undefined) {
    throw new Error(
      `Model ${JSON.stringify(`${authored.preset.mainModel.provider}/${authored.preset.mainModel.model}`)} is unavailable`,
    );
  }
  const connection = providerConnection(
    configuredProvider,
    sourceModel.provider,
    options.authored.root,
  );
  const model: Model<Api> =
    connection.baseUrl === undefined
      ? { ...sourceModel }
      : { ...sourceModel, baseUrl: connection.baseUrl };
  if (targetAttachments.length > 0 && !model.input.includes('image')) {
    throw new Error('The selected model does not accept images');
  }
  // The snapshot holds only what no committed leaf covers, so every position
  // it carries is already in the live region. Read attachments and run Memory
  // recall concurrently once their inputs are known.
  const imageFiles = model.input.includes('image') ? session.imageFiles : [];
  const expand = createPromptExpander({
    card: authored.writing,
    persona: authored.preset.persona,
    model: model.id,
    now: options.now,
    timezone: authored.config.application.timezone,
    previousUserMessageAt,
    variables,
    todos,
  });
  const newestUserPosition = session.positions.findLast(
    (position) => position.role === 'user',
  );
  const memoryUserSource =
    newestUserPosition?.role === 'user' ? newestUserPosition.source : '';
  const [imageEntries, recalledMemory] = await Promise.all([
    Promise.all(
      imageFiles.map(async ({ id, storageKey }) => {
        return [
          id,
          (await options.storage.readAttachmentFile(storageKey)).toString(
            'base64',
          ),
        ] as const;
      }),
    ),
    recallMemory(
      capabilities,
      options.capabilities,
      options.sessionId,
      session.botSlug,
      memoryUserSource,
      options.now,
      expand,
      options.signal ?? new AbortController().signal,
    ),
  ]);
  const imageData = new Map(imageEntries);
  const messages = transcript(
    session.positions,
    imageData,
    model.input.includes('image'),
  );
  if (recalledMemory !== null) {
    const user = messages.findLast((message) => message.role === 'user');
    if (user !== undefined) {
      user.content =
        typeof user.content === 'string'
          ? `${recalledMemory}${user.content}`
          : user.content.map((part, index) =>
              index === 0 && part.type === 'text'
                ? { ...part, text: `${recalledMemory}${part.text}` }
                : part,
            );
    }
  }
  const tools = buildAttemptTools({
    now: options.now,
    timezone: authored.config.application.timezone,
    previousUserMessageAt,
    variables,
    todos,
    storage: options.storage,
    sessionId: options.sessionId,
    botSlug: session.botSlug,
    capabilities,
    resources: options.capabilities,
    terminalTimeoutMs: limits.terminalTimeoutMs,
    terminalMaxOutputChars: limits.terminalMaxOutputChars,
    maxToolResultChars: limits.maxToolResultChars,
  });
  const context = compileAssemblyContext({
    messages,
    leaves: session.leaves,
    authored,
    now: options.now,
    expand,
    capabilities,
    tools,
  });
  const effort = authored.preset.mainEffort;

  return Object.freeze({
    botSlug: session.botSlug,
    context,
    model: Object.freeze(model),
    models: options.models,
    streamOptions: Object.freeze({
      ...(connection.apiKey === undefined ? {} : { apiKey: connection.apiKey }),
      ...(effort === 'off' ? {} : { reasoning: effort }),
      timeoutMs: limits.modelCallTimeoutMs,
      maxRetries: 0,
      cacheRetention: 'short',
      sessionId: options.sessionId,
      ...(model.provider === 'openrouter'
        ? { headers: Object.freeze({ 'x-session-id': options.sessionId }) }
        : {}),
    }),
    tools,
    memoryRetain:
      capabilities.memory?.retains === true
        ? mcpToolName(capabilities.memory.dependency, 'retain')
        : null,
    memoryUserSource,
    speakers: Object.freeze(
      speakerNames({
        user: expand(authored.preset.persona.name),
        bot: expand(authored.writing.name),
      }),
    ),
    limits: Object.freeze({
      maxModelCalls: limits.maxModelCallsPerTurn,
      maxToolCalls: limits.maxToolCallsPerTurn,
      maxToolResultChars: limits.maxToolResultChars,
      maxToolResultCharsTotal: limits.maxToolResultCharsTotal,
    }),
  });
}

function compileAssemblyContext(input: {
  messages: Message[];
  leaves: readonly CommittedLeaf[];
  authored: AuthoredAttempt;
  now: Date;
  expand: PromptExpander;
  capabilities: SelectedCapabilities;
  tools: readonly AttemptTool[];
}): Context {
  const { expand } = input;
  const systemPrompt = scaffoldPrompt({
    card: input.authored.writing,
    preset: input.authored.preset,
    expand,
    skills: input.capabilities.skills,
  }).join('\n\n');

  const injections: { depth: number; content: string }[] = [];
  const depthPrompt = input.authored.writing.extensions.depth_prompt;
  const depth = taggedBlock('depth_prompt', expand(depthPrompt?.prompt ?? ''));
  if (depth !== '')
    injections.push({ depth: depthPrompt?.depth ?? 4, content: depth });

  const post = taggedBlock(
    'post_history_instructions',
    expand(input.authored.writing.post_history_instructions),
  );
  if (post !== '') injections.push({ depth: 0, content: post });

  const newestUser = input.messages.findLastIndex(
    (message) => message.role === 'user',
  );
  const lowered: Message[] = [];
  for (let boundary = 0; boundary <= input.messages.length; boundary += 1) {
    const semantic = injections
      .filter(({ depth }) => Math.max(0, newestUser - depth) === boundary)
      .map(({ content }) => content);
    if (semantic.length > 0)
      lowered.push(semanticUserMessage(semantic.join('\n\n'), input.now));
    const message = input.messages[boundary];
    if (message !== undefined) lowered.push(message);
  }

  const leaves = input.leaves.filter((leaf) => leaf.summary !== '');
  const leafMessages: Message[] = [];
  if (leaves.length > 0) {
    const preview = `<conversation_memory>\n${leaves
      .map(
        (leaf) =>
          `<summary exchanges="${String(Math.floor(leaf.startOrdinal / 2) + 1)}..${String(Math.floor(leaf.endOrdinal / 2) + 1)}">\n${leaf.summary}\n</summary>`,
      )
      .join('\n')}\n</conversation_memory>`;
    leafMessages.push({
      role: 'user',
      content: preview,
      timestamp: Date.parse(leaves[0]?.createdAt ?? input.now.toISOString()),
    });
  }

  const messages = [...leafMessages, ...lowered];
  return deepFreeze({
    systemPrompt,
    messages,
    ...(input.tools.length === 0
      ? {}
      : {
          tools: input.tools.map(
            ({ execute: _execute, ...definition }) => definition,
          ),
        }),
  });
}

function semanticUserMessage(content: string, now: Date): Message {
  return { role: 'user', content, timestamp: now.getTime() };
}

function transcript(
  positions: ContextPosition[],
  imageData: ReadonlyMap<string, string>,
  imageCapable: boolean,
): Message[] {
  const messages: Message[] = [];
  for (const position of positions) {
    if (position.role === 'user') {
      const images = imageCapable
        ? position.attachments.map((attachment) => ({
            type: 'image' as const,
            data: imageData.get(attachment.id) ?? '',
            mimeType: attachment.mimeType,
          }))
        : [];
      messages.push({
        role: 'user',
        content:
          images.length === 0
            ? position.source
            : [{ type: 'text', text: position.source }, ...images],
        timestamp: Date.parse(position.createdAt),
      });
      continue;
    }
    const selected = position.variant;
    if (selected.source.trim() === '') continue;
    if (selected.source === NO_RESPONSE) continue;
    messages.push({
      role: 'assistant',
      content: [{ type: 'text', text: selected.source }],
      api: 'stored',
      provider: selected.provider,
      model: selected.model,
      usage: storedUsage(selected.usage.at(-1)),
      stopReason: 'stop',
      timestamp: Date.parse(selected.createdAt),
    });
  }
  return messages;
}

/**
 * The exact user text one command contributes. The stored position source and
 * this attempt's live message are the same string, so swiping a scheduled
 * position replays the occurrence the model originally answered instead of a
 * bare marker.
 */
export function commandSource(
  command: Exclude<EngineAttemptCommand, { kind: 'swipe' }>,
): string {
  if (command.kind === 'reply') return command.text;
  return scheduledEventSource(command);
}

function scaffoldPrompt(input: {
  card: Card;
  preset: Preset;
  expand: PromptExpander;
  skills: readonly SkillSnapshot[];
}): string[] {
  const { card, preset, expand } = input;
  const system = expand(card.system_prompt);
  const bot = [
    `Name: ${expand(card.name)}`,
    card.description.trim() === ''
      ? ''
      : `Description:\n${expand(card.description)}`,
    card.personality.trim() === ''
      ? ''
      : `Personality:\n${expand(card.personality)}`,
  ].filter(Boolean);
  return [
    system.trim(),
    taggedBlock('bot', bot.join('\n\n')),
    taggedBlock('example_dialogue', expand(card.mes_example)),
    taggedBlock(
      'persona',
      `Name: ${expand(preset.persona.name)}\n\n${expand(preset.persona.description)}`,
    ),
    taggedBlock('scenario', expand(card.scenario)),
    taggedBlock(
      'skills',
      input.skills
        .map((skill) => `${skill.name}: ${skill.description}`)
        .join('\n'),
    ),
    taggedBlock('instructions', expand(preset.prompts.instructions)),
  ].filter((block) => block !== '');
}

const RECALL_LIMIT = 12_000;

async function recallMemory(
  capabilities: SelectedCapabilities,
  resources: ActivatedCapabilities,
  sessionId: string,
  bot: string,
  query: string,
  now: Date,
  expand: PromptExpander,
  signal: AbortSignal,
): Promise<string | null> {
  if (capabilities.memory === null) return null;
  if (query.length === 0) return null;
  try {
    const raw = await resources.call(
      mcpToolName(capabilities.memory.dependency, 'recall'),
      { query, bot, session: sessionId, at: now.toISOString() },
      signal,
    );
    // Clip input and bound output so a large recall cannot multiply macro work.
    const recalled = expand(raw.slice(0, RECALL_LIMIT), RECALL_LIMIT);
    if (recalled.trim().length === 0) return null;
    return `${taggedBlock('memory', recalled)}\n\n`;
  } catch {
    // Memory is optional desired state; ordinary conversation remains available.
    return null;
  }
}

/** Optional usage fields are absent rather than explicitly undefined. */
function storedUsage(usage: StoredVariant['usage'][number] | undefined): Usage {
  if (usage === null || usage === undefined) return zeroUsage();
  const {
    cacheWrite1h,
    reasoning,
    cost: { totalFromProvider, ...cost },
    ...rest
  } = usage;
  return {
    ...rest,
    cost: {
      ...cost,
      ...(totalFromProvider === undefined ? {} : { totalFromProvider }),
    },
    ...(cacheWrite1h === undefined ? {} : { cacheWrite1h }),
    ...(reasoning === undefined ? {} : { reasoning }),
  };
}

function zeroUsage(): Usage {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}
