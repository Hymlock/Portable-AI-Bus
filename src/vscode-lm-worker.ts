import * as vscode from 'vscode';
import { CapabilityRunner } from './capabilities';
import {
  LanguageModel,
  ModelMessage,
  ModelSelector,
  ModelTool,
  RunLmWorkerOptions,
  WorkerTool,
  runLmWorker
} from './lm-worker';
import { BusHaltedError, MailboxStore } from './mailbox';

export type VscodeLmWorkerOptions = {
  root: string;
  seat: string;
  model: vscode.LanguageModelChat;
  prompt: string;
  allowedTools: string[];
  maxTurns: number;
  token: vscode.CancellationToken;
  onStopped?: (reason: string, partial: string) => Promise<void>;
};

export async function runVscodeLmWorker(options: VscodeLmWorkerOptions) {
  const mailbox = new MailboxStore(options.root);
  await mailbox.registerAgents([options.seat], true);
  const source = new vscode.CancellationTokenSource();
  const subscription = options.token.onCancellationRequested(() => source.cancel());
  if (options.token.isCancellationRequested) source.cancel();
  const timer = setTimeout(() => source.cancel(), 120_000);
  const reads = new Set<number>();
  const claims = new Set<string>();
  let partial = '';
  const tools = workspaceTools(mailbox, new CapabilityRunner(options.root), options.seat, source.token, reads, claims);
  const selector: ModelSelector = {
    async select(identity) {
      return identity.vendor === options.model.vendor && identity.id === options.model.id
        ? [adaptModel(options.model, source.token)]
        : [];
    }
  };
  const workerOptions: RunLmWorkerOptions = {
    identity: { vendor: options.model.vendor, id: options.model.id },
    prompt: options.prompt,
    selector,
    tools,
    allowedTools: options.allowedTools,
    cancellation: source.token,
    onText: text => { partial += text; },
    limits: { maxTurns: options.maxTurns, maxToolMs: 120_000 },
    beforeTurn: async () => { await requireRunning(mailbox); }
  };
  try {
    const result = await runLmWorker(workerOptions);
    if (reads.size) await mailbox.acknowledge(options.seat, [...reads]);
    return result;
  } catch (error) {
    await options.onStopped?.(error instanceof Error ? error.message : String(error), partial);
    throw error;
  } finally {
    clearTimeout(timer);
    subscription.dispose();
    source.cancel();
    source.dispose();
    if (claims.size) await mailbox.release(options.seat, [...claims]);
  }
}

function adaptModel(model: vscode.LanguageModelChat, token: vscode.CancellationToken): LanguageModel {
  return {
    vendor: model.vendor,
    id: model.id,
    async sendRequest(request) {
      const messages = request.messages.map(toVscodeMessage);
      const tools = request.tools.map((tool) => ({
        name: tool.name,
        description: tool.description ?? '',
        inputSchema: asSchema(tool.inputSchema)
      }));
      const response = await model.sendRequest(messages, {
        justification: 'Run one user-requested, bounded Portable AI Bus workspace action.',
        tools
      }, token);
      return fromVscodeStream(response.stream);
    }
  };
}

function toVscodeMessage(message: ModelMessage) {
  if (message.role === 'assistant') {
    return vscode.LanguageModelChatMessage.Assistant(message.parts.map((part) => {
      if (part.type === 'text') return new vscode.LanguageModelTextPart(part.text);
      return new vscode.LanguageModelToolCallPart(part.callId, part.name, part.input as object);
    }));
  }
  return vscode.LanguageModelChatMessage.User(message.parts.map((part) => {
    if (part.type === 'text') return new vscode.LanguageModelTextPart(part.text);
    return new vscode.LanguageModelToolResultPart(part.callId, [new vscode.LanguageModelTextPart(JSON.stringify(part.result))]);
  }));
}

export async function* fromVscodeStream(stream: AsyncIterable<vscode.LanguageModelTextPart | vscode.LanguageModelToolCallPart | unknown>) {
  for await (const part of stream) {
    if (part instanceof vscode.LanguageModelTextPart) {
      yield { type: 'text', text: part.value };
    } else if (part instanceof vscode.LanguageModelToolCallPart) {
      yield { type: 'tool_call', callId: part.callId, name: part.name, input: part.input };
    }
  }
}

function workspaceTools(mailbox: MailboxStore, capabilities: CapabilityRunner, seat: string, token: vscode.CancellationToken, reads: Set<number>, claims: Set<string>): WorkerTool[] {
  return [
    // Brief by default: the full status (every claim, every seat) is an operator view and
    // must not be fed to a model on every turn.
    tool('mailbox_status', 'Read halt state, agents, unread counts, queue depth and your claims (brief).', {}, async () => mailbox.statusBrief(seat)),
    tool('mailbox_inbox', 'Peek at this seat inbox without acknowledging messages.', {
      type: 'object', properties: { all: { type: 'boolean' } }, additionalProperties: false
    }, async (input) => {
      const messages = await mailbox.inbox(seat);
      return input.all === true ? messages : messages.slice(0, 1);
    }),
    tool('mailbox_read', 'Read waiting mail. It is marked read only when this run finishes successfully.', {
      type: 'object', properties: { all: { type: 'boolean' } }, additionalProperties: false
    }, async (input) => {
      await requireRunning(mailbox);
      const pending = (await mailbox.inbox(seat)).filter(m => !reads.has(m.seq));
      const batch = input.all === true ? pending : pending.slice(0, 1);
      batch.forEach(m => reads.add(m.seq));
      return batch;
    }),
    tool('mailbox_send', 'Send a durable message from this seat to a registered seat.', {
      type: 'object',
      properties: {
        to: { type: 'string' }, kind: { type: 'string' }, subject: { type: 'string' }, body: { type: 'string' },
        // Item 18, audit finding: `supersedes` existed only on MailboxStore.send, so every
        // caller that reaches the store through a tool surface silently dropped it. A
        // capability no caller can invoke is not implemented.
        supersedes: { type: 'integer', minimum: 1 }, supersedeReason: { type: 'string' }
      },
      required: ['to', 'subject', 'body'], additionalProperties: false
    }, async (input) => {
      const to = requiredString(input.to, 'to', 100);
      const status = await requireRunning(mailbox);
      if (!status.agents.includes(to)) throw new Error(`Unknown mailbox recipient: ${to}`);
      return mailbox.send({
        from: seat,
        to,
        kind: optionalString(input.kind, 'kind', 100) || 'note',
        subject: requiredString(input.subject, 'subject', 1_000),
        body: requiredString(input.body, 'body', 256 * 1024),
        // Forwarded, not defaulted: `undefined` must reach the store so its own rule about
        // what a bare send means stays the single definition.
        ...(input.supersedes === undefined ? {} : { supersedes: requiredInteger(input.supersedes, 'supersedes') }),
        ...(input.supersedeReason === undefined
          ? {}
          : { supersedeReason: optionalString(input.supersedeReason, 'supersedeReason', 1_000) })
      });
    }),
    tool('mailbox_claim', 'Hold existing workspace-relative paths now; a successful result is final and needs no acceptance step.', {
      type: 'object', properties: { paths: { type: 'array', items: { type: 'string' } }, why: { type: 'string' } },
      required: ['paths'], additionalProperties: false
    }, async (input) => {
      await requireRunning(mailbox);
      const requested = stringArray(input.paths, 'paths');
      const previous = (await mailbox.status()).claims[seat] ?? [];
      if (token.isCancellationRequested) throw new Error('The run was stopped.');
      const held = await mailbox.claim({ agent: seat, paths: requested, why: optionalString(input.why, 'why', 1_000) });
      for (const item of held) if (!previous.some(old => old.path === item.path)) claims.add(item.path);
      if (token.isCancellationRequested && claims.size) await mailbox.release(seat, [...claims]);
      return {
        status: 'HELD NOW',
        message: 'The requested paths are HELD NOW. No acceptance or further claim step is required.',
        requested,
        held
      };
    }),
    tool('mailbox_release', 'Release exact paths held by this seat, or all when paths is omitted.', {
      type: 'object', properties: { paths: { type: 'array', items: { type: 'string' } } }, additionalProperties: false
    }, async (input) => {
      await requireRunning(mailbox);
      const paths = input.paths === undefined ? [...claims] : stringArray(input.paths, 'paths');
      if (paths.some(p => !claims.has(p))) throw new Error('Only release files reserved during this run.');
      if (!paths.length) return [];
      const released = await mailbox.release(seat, paths);
      paths.forEach(p => claims.delete(p));
      return released;
    }),
    tool('capability_list', 'List allowlisted capabilities granted to this seat.', {}, async () =>
      (await capabilities.list()).filter((item) => (item.allowedSeats ?? []).some((allowed) => allowed === '*' || allowed === seat))
    ),
    tool('capability_run', 'Run one capability explicitly granted to this seat and return its evidence receipt.', {
      type: 'object', properties: { id: { type: 'string' }, timeoutMs: { type: 'integer' } },
      required: ['id'], additionalProperties: false
    }, async (input) => {
      await requireRunning(mailbox);
      const controller = new AbortController();
      if (token.isCancellationRequested) controller.abort();
      const subscription = token.onCancellationRequested(() => controller.abort());
      try {
        return await capabilities.run(requiredString(input.id, 'id', 100), {
          seat,
          signal: controller.signal,
          timeoutMs: input.timeoutMs === undefined ? undefined : requiredInteger(input.timeoutMs, 'timeoutMs')
        });
      } finally {
        subscription.dispose();
      }
    })
  ];
}

function tool(name: string, description: string, inputSchema: object, execute: WorkerTool['execute']): WorkerTool {
  return { name, description, inputSchema, execute };
}

async function requireRunning(mailbox: MailboxStore) {
  // Rounds are no longer a limit: only an explicit halt stops the seat. The queue-depth guard
  // is enforced by the store on send (QueueFullError), not here. snapshot() is lock-free state
  // only - no message scan, no git - so this per-turn check stays cheap.
  const status = await mailbox.snapshot();
  if (status.halted) {
    throw new BusHaltedError(status.stopReason ?? 'bus halted');
  }
  return status;
}

function requiredString(value: unknown, field: string, max: number) {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > max || value.includes('\0')) {
    throw new Error(`${field} must be a non-empty string up to ${max} characters.`);
  }
  return value;
}

function optionalString(value: unknown, field: string, max: number) {
  if (value === undefined || value === null || value === '') return '';
  return requiredString(value, field, max);
}

function stringArray(value: unknown, field: string) {
  if (!Array.isArray(value) || value.length === 0 || value.length > 256) throw new Error(`${field} must be a non-empty array.`);
  return value.map((item) => requiredString(item, field, 4_096));
}

function requiredInteger(value: unknown, field: string) {
  if (!Number.isSafeInteger(value)) throw new Error(`${field} must be an integer.`);
  return value as number;
}

function asSchema(value: unknown): object | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as object : undefined;
}
