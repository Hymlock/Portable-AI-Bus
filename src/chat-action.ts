import { PHASES, type Phase } from './bus';
import { busOrder } from './person-texts';

export type ChatAction =
  | { kind: 'help' }
  | { kind: 'instructions' }
  | { kind: 'init' }
  | { kind: 'status' }
  | { kind: 'prompt' }
  | { kind: 'suspend' }
  | { kind: 'resume' }
  | { kind: 'pauseBus' }
  | { kind: 'continueBus' }
  | { kind: 'remove' }
  | { kind: 'removeHint' }
  | { kind: 'settings' }
  | { kind: 'setPhase'; phase: Phase }
  | { kind: 'start'; task: string; goal?: string; validation?: string }
  | { kind: 'mailboxStatus' }
  | { kind: 'mailboxInbox'; agent?: string }
  | { kind: 'mailboxSend' }
  | { kind: 'mailboxClaim' }
  | { kind: 'mailboxRelease' };

/** What the person asked for in the VS Code chat. "request" is the command they picked, if any, and their words. */
export function parseChatAction(request: { command?: string; prompt: string }): ChatAction {
  if (request.command === 'help') {
    return { kind: 'help' };
  }
  if (request.command === 'instructions') {
    return { kind: 'instructions' };
  }
  if (request.command === 'settings') {
    return { kind: 'settings' };
  }
  if (request.command === 'init') {
    return { kind: 'init' };
  }
  if (request.command === 'status') {
    return { kind: 'status' };
  }
  if (request.command === 'prompt') {
    return { kind: 'prompt' };
  }
  if (request.command === 'suspend') {
    return { kind: 'suspend' };
  }
  if (request.command === 'resume') {
    return { kind: 'resume' };
  }
  if (request.command === 'pause') {
    return { kind: 'pauseBus' };
  }
  if (request.command === 'continue') {
    return { kind: 'continueBus' };
  }
  if (request.command === 'remove') {
    return { kind: 'remove' };
  }
  if (request.command === 'mailboxStatus' || request.command === 'mailbox') {
    return { kind: 'mailboxStatus' };
  }
  if (request.command === 'inbox') {
    const agent = request.prompt.trim().split(/\s+/)[0];
    return { kind: 'mailboxInbox', agent: agent || undefined };
  }
  if (request.command === 'send') {
    return { kind: 'mailboxSend' };
  }
  if (request.command === 'claim') {
    return { kind: 'mailboxClaim' };
  }
  if (request.command === 'release') {
    return { kind: 'mailboxRelease' };
  }
  if (request.command === 'phase') {
    const token = request.prompt.trim().toUpperCase();
    if (!isPhase(token)) {
      throw new Error(`Unknown phase. Use one of: ${PHASES.join(', ')}`);
    }
    return { kind: 'setPhase', phase: token };
  }
  if (request.command === 'start') {
    return parseStartAction(request.prompt);
  }

  const prompt = request.prompt.trim();
  const lower = prompt.toLowerCase();

  if (!prompt || lower === 'help') {
    return { kind: 'help' };
  }
  const order = busOrder(prompt);
  if (order) {
    return { kind: order };
  }
  if (/\b(instructions|guide|human guide)\b/.test(lower)) {
    return { kind: 'instructions' };
  }
  if (/\bsettings\b/.test(lower)) {
    return { kind: 'settings' };
  }
  if (/\bmailbox\s+status\b/.test(lower) || /\bunread\b/.test(lower) || lower === 'mailbox') {
    return { kind: 'mailboxStatus' };
  }
  if (/\binbox\b/.test(lower)) {
    const match = prompt.match(/\binbox\b(?:\s+for)?\s+([a-zA-Z0-9_.-]+)/i);
    return { kind: 'mailboxInbox', agent: match?.[1] };
  }
  if (/\b(send message|mailbox send|send on the bus)\b/.test(lower)) {
    return { kind: 'mailboxSend' };
  }
  if (/\brelease\b/.test(lower) && /\bclaim/.test(lower)) {
    return { kind: 'mailboxRelease' };
  }
  if (/\bclaim\b/.test(lower)) {
    return { kind: 'mailboxClaim' };
  }
  if (/\bstatus\b/.test(lower)) {
    return { kind: 'status' };
  }
  if (/\b(prompt|next step|next prompt)\b/.test(lower)) {
    return { kind: 'prompt' };
  }
  // Removing the bus deletes its messages for good, so words alone never start it: only the /remove command does, and that asks first.
  if (/\b(remove|uninstall|delete)\b/.test(lower) && /\bbus\b/.test(lower)) {
    return { kind: 'removeHint' };
  }

  const phaseMatch = prompt.match(/^(?:please\s+)?(?:set|move|change)\s+(?:the\s+)?phase\s+(?:to\s+)?([A-Z_]+)[ .!]*$/i);
  if (phaseMatch) {
    const phase = phaseMatch[1].toUpperCase();
    if (!isPhase(phase)) {
      throw new Error(`Unknown phase. Use one of: ${PHASES.join(', ')}`);
    }
    return { kind: 'setPhase', phase };
  }

  if (/^(please )?(start|begin|init(ialize)?)\s+((a|the|new|a new)\s+)?task\b/.test(lower)) {
    return parseStartAction(prompt);
  }

  return { kind: 'help' };
}

function parseStartAction(prompt: string): ChatAction {
  const labeledTask = prompt.match(/task\s*:\s*(.+?)(?=\s+\b(goal|validation)\s*:|$)/i);
  const labeledGoal = prompt.match(/goal\s*:\s*(.+?)(?=\s+\b(validation)\s*:|$)/i);
  const labeledValidation = prompt.match(/validation\s*:\s*(.+)$/i);

  const naturalMatch = prompt.match(
    /\b(?:start|begin|init(?:ialize)?)\b(?:\s+(?:a|the))?\s*task(?:\s+to)?\s+(.+?)(?:\s+goal(?:\s+is)?\s+(.+?))?(?:\s+validation(?:\s+is)?\s+(.+))?$/i
  );

  const task = labeledTask?.[1]?.trim() || naturalMatch?.[1]?.trim();
  const goal = labeledGoal?.[1]?.trim() || naturalMatch?.[2]?.trim();
  const validation = labeledValidation?.[1]?.trim() || naturalMatch?.[3]?.trim();

  if (!task) {
    throw new Error('Could not determine the task. Use `/start task: ... goal: ... validation: ...`.');
  }

  return {
    kind: 'start',
    task,
    goal,
    validation
  };
}

function isPhase(value: string): value is Phase {
  return (PHASES as readonly string[]).includes(value);
}
