import { execFile } from 'node:child_process';
import * as vscode from 'vscode';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { PHASES, type Phase, WorkspaceBus } from './bus';
import { lockOwnerAlive } from './lock-owner';
import { parseChatAction, type ChatAction } from './chat-action';
import { BusMessage, MailboxStatus, MailboxStore, plainMessage } from './mailbox';
import { CapabilityRunner } from './capabilities';
import { runVscodeLmWorker } from './vscode-lm-worker';
import { HarnessManager } from './harness-manager';
import { ReminderTracker } from './reminders';
import { plainError, taskRequest } from './person-texts';

const activeLmWorkers = new Set<string>();
const LM_WORKER_SEAT = 'pab-lm-worker';
const harnessManager = new HarnessManager();
const PAUSED_TEXT = 'The bus is paused. Work that has begun isn\'t stopped. Run "Portable AI Bus: Continue the Bus" to go on.';

export async function activate(context: vscode.ExtensionContext) {
  if (!vscode.workspace.isTrusted) return;
  const bus = new WorkspaceBus(context);
  context.subscriptions.push(pageChanges, vscode.workspace.registerTextDocumentContentProvider('portable-ai-bus', {
    onDidChange: pageChanges.event,
    provideTextDocumentContent: uri => pages.get(uri.toString()) ?? 'Run the command again to refresh this page.'
  }), vscode.workspace.onDidCloseTextDocument(doc => pages.delete(doc.uri.toString())));
  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 10);
  statusBar.command = 'portableAiBus.showStatus';
  context.subscriptions.push(statusBar);
  const mailboxWatcher = vscode.workspace.createFileSystemWatcher('**/.ai-bus/runtime/mailbox/**/*');
  context.subscriptions.push(mailboxWatcher);
  const reminderTracker = new ReminderTracker();
  let reminderTimer: NodeJS.Timeout | undefined;
  let reminderPollActive = false;
  const checkedVersions = new Set<string>();
  let workflowSync = Promise.resolve();

  const refreshStatusBar = async () => {
    const settings = bus.getConfiguration();
    if (!settings.showStatusBar) {
      statusBar.hide();
      return;
    }

    try {
      const root = await bus.getWorkspaceRoot();
      if (!checkedVersions.has(root) && await bus.isInitialized(root)) {
        checkedVersions.add(root);
        const notice = await bus.upgradeNotice(root);
        if (notice) void vscode.window.showWarningMessage(notice);
      }
      if (!(await bus.isInitialized(root))) {
        statusBar.text = bus.phaseLabel();
        statusBar.tooltip = 'Click to set up the bus in this project.';
        statusBar.show();
        return;
      }

      const suspended = await bus.isSuspended(root);
      const status = suspended ? undefined : await bus.getStatus(root);
      let label = bus.phaseLabel(status, suspended);
      let tooltip = suspended || !status ? 'Portable AI Bus is suspended.' : bus.renderStatus(status);

      try {
        const mailbox = await new MailboxStore(root).status();
        if (mailbox.halted) label = 'AI Bus: Paused';
        const unreadTotal = Object.values(mailbox.unread).reduce((sum, count) => sum + count, 0);
        if (unreadTotal > 0) {
          label = `${label} · ✉${unreadTotal}`;
        }
        tooltip = `${tooltip}\n\n${renderMailboxStatus(mailbox)}`;
        const staleSeats = await readStaleWorkerSeats(root);
        if (staleSeats.length > 0) {
          label = `${label} | stale:${staleSeats.length}`;
          tooltip = `${tooltip}\n\nAdvisory stale worker heartbeats: ${staleSeats.join(', ')}`;
        }
      } catch {
        // Mailbox may not be initialized yet.
      }

      if (!await serverRunning(root, harnessManager.owns(root))) label += ' | Server off';
      statusBar.text = label;
      statusBar.tooltip = tooltip;
      statusBar.show();
    } catch (error) {
      statusBar.text = 'AI Bus: Unavailable';
      statusBar.tooltip = asErrorMessage(error);
      statusBar.show();
    }
  };

  const checkReminders = async () => {
    if (reminderPollActive) return;
    reminderPollActive = true;
    try {
      const root = await bus.getWorkspaceRoot();
      if (!(await bus.isInitialized(root)) || await bus.isSuspended(root)) {
        reminderTracker.reset(root);
        return;
      }
      const store = mailboxFor(root);
      const mailbox = await store.status();
      const [inboxes, staleSeats] = await Promise.all([
        Promise.all(mailbox.agents.map(async (agent) => [agent, await store.inbox(agent)] as const)),
        readStaleWorkerSeats(root)
      ]);
      const newestUnreadSeq = Object.fromEntries(inboxes.map(([agent, messages]) => [agent, Math.max(0, ...messages.map((message) => message.seq))]));
      const transitions = reminderTracker.observe(root, { unread: mailbox.unread, newestUnreadSeq, staleSeats });
      const config = vscode.workspace.getConfiguration('portableAiBus');
      if (config.get<boolean>('reminders.notifyUnread', true) && transitions.unreadAgents.length > 0) {
        const detail = transitions.unreadAgents.map(({ agent, count }) => `${agent} (${count})`).join(', ');
        const running = await serverRunning(root, harnessManager.owns(root));
        const notice = running ? `Messages are waiting for ${detail}. Ask the assistant to check mail.`
          : `Messages are waiting for ${detail}. The server appears to be off. Ask your assistant to start the bus.`;
        void vscode.window.showInformationMessage(notice, 'Show Mailbox')
          .then((action) => { if (action === 'Show Mailbox') void vscode.commands.executeCommand('portableAiBus.mailboxStatus'); });
      }
      if (config.get<boolean>('reminders.notifyStaleWorkers', true) && transitions.staleSeats.length > 0) {
        void vscode.window.showWarningMessage(
          `No recent answer from ${transitions.staleSeats.join(', ')}. The messages are saved. Ask your assistant to check on them.`,
          'Show Server and Workers'
        ).then((action) => { if (action === 'Show Server and Workers') void vscode.commands.executeCommand('portableAiBus.showHarnessStatus'); });
      }
    } catch {
      // Missing workspace/runtime state is normal while folders and bus state change.
    } finally {
      reminderPollActive = false;
      void refreshStatusBar();
    }
  };

  const restartReminderTimer = () => {
    if (reminderTimer) clearInterval(reminderTimer);
    const seconds = vscode.workspace.getConfiguration('portableAiBus').get<number>('reminders.intervalSeconds', 15);
    reminderTimer = setInterval(() => { void checkReminders(); void refreshStatusBar(); }, Math.max(5, Math.min(600, seconds)) * 1_000);
    reminderTimer.unref();
  };
  context.subscriptions.push(new vscode.Disposable(() => {
    if (reminderTimer) clearInterval(reminderTimer);
  }));

  context.subscriptions.push(
    vscode.commands.registerCommand('portableAiBus.chooseFolder', async () => {
      await bus.getWorkspaceRoot(true, true);
      await refreshStatusBar();
      await checkReminders();
    }),
    vscode.commands.registerCommand('portableAiBus.initializeWorkspace', async () => {
      await withWorkspaceAction(bus, async (root) => {
        await bus.initializeWorkspace(root);
        void refreshStatusBar();
        await explainStart(root, true);
      });
    }),
    vscode.commands.registerCommand('portableAiBus.startTask', async () => {
      await withWorkspaceAction(bus, async (root) => {
        const task = await vscode.window.showInputBox({
          prompt: 'Task',
          placeHolder: 'Fix checkout race condition'
        });
        if (!task) {
          return;
        }

        const goal = await vscode.window.showInputBox({
          prompt: 'Goal',
          placeHolder: 'Resolve the bug and keep validations green'
        });
        if (goal === undefined) return;
        const validation = await vscode.window.showInputBox({
          prompt: 'Validation',
          placeHolder: 'npm test'
        });
        if (validation === undefined) return;

        await startTask(bus, root, { task, goal, validation });
        const request = taskRequest(task, goal, validation);
        void vscode.window.showInformationMessage(
          'Task saved. No assistant has received it yet. Paste it into your assistant’s chat.',
          'Copy the Task'
        ).then(choice => { if (choice === 'Copy the Task') return vscode.env.clipboard.writeText(request); });
        await showMarkdownDocument('Portable AI Bus Status', bus.renderStatus(await bus.getStatus(root)));
        void refreshStatusBar();
      });
    }),
    vscode.commands.registerCommand('portableAiBus.showStatus', async () => {
      await withWorkspaceAction(bus, async (root) => {
        if (!await bus.isInitialized(root)) return maybeOfferInitialization(bus, root);
        await showMarkdownDocument('Portable AI Bus Status', bus.renderStatus(await bus.getStatus(root)));
      });
    }),
    vscode.commands.registerCommand('portableAiBus.showPrompt', async () => {
      await withBus(bus, async (root) => {
        const prompt = await bus.getPrompt(root);
        await showMarkdownDocument('Portable AI Bus Prompt', ['# Next Prompt', '', '```text', prompt, '```'].join('\n'));
      });
    }),
    vscode.commands.registerCommand('portableAiBus.setPhase', async () => {
      await withBus(bus, async (root) => {
        const selected = await vscode.window.showQuickPick(PHASES, { placeHolder: 'Select the new workflow phase' });
        if (!selected) {
          return;
        }
        await bus.setPhase(root, selected as Phase);
        void refreshStatusBar();
        await showMarkdownDocument('Portable AI Bus Status', bus.renderStatus(await bus.getStatus(root)));
      });
    }),
    vscode.commands.registerCommand('portableAiBus.suspend', async () => {
      await withBus(bus, async (root) => {
        await bus.rememberServer(root, false);
        await harnessManager.stop(root);
        await bus.suspend(root);
        reminderTracker.reset(root);
        void refreshStatusBar();
        void vscode.window.showInformationMessage('The instruction files of the bus are put away. This doesn\'t pause the work. Run "Portable AI Bus: Bring the Bus\'s Files Back" when you need them.');
      });
    }),
    vscode.commands.registerCommand('portableAiBus.resume', async () => {
      await withWorkspaceAction(bus, async (root) => {
        await bus.resume(root);
        void refreshStatusBar();
        void vscode.window.showInformationMessage('The instruction files of the bus are back.');
      });
    }),
    vscode.commands.registerCommand('portableAiBus.pauseBus', async () => {
      await withBus(bus, async (root) => {
        await pause(root);
        void refreshStatusBar();
        void vscode.window.showInformationMessage(PAUSED_TEXT);
      });
    }),
    vscode.commands.registerCommand('portableAiBus.continueBus', async () => {
      await withBus(bus, async (root) => {
        await mailboxFor(root).resume();
        void refreshStatusBar();
        void vscode.window.showInformationMessage('The bus continues.');
      });
    }),
    vscode.commands.registerCommand('portableAiBus.remove', async () => {
      let removed = false;
      await withWorkspaceAction(bus, async (root) => {
        if (await bus.serverRunsElsewhere(root)) throw new Error('The server of this bus still runs in another window or program. End it there first. Nothing was deleted.');
        const name = path.basename(root);
        const confirmed = await vscode.window.showWarningMessage(`Delete the bus from "${name}"?`, { modal: true, detail: [
          'Deleted for good: all messages, goals, proof of work, logs, settings and specialists in ".ai-bus", and everything in "tmp/ai-prompts".',
          'Kept: your project, instruction files that you changed, and ".ai-bus/toolchains".',
          'This can\'t be undone. To keep a copy, cancel and copy the folder ".ai-bus" first.'
        ].join('\n\n') }, 'Delete the Bus');
        if (confirmed !== 'Delete the Bus') {
          return;
        }
        await bus.rememberServer(root, false);
        await harnessManager.stop(root);
        const notes = await bus.remove(root);
        removed = true;
        reminderTracker.reset(root);
        void refreshStatusBar();
        void vscode.window.showInformationMessage(`The bus was removed from "${name}".`);
        if (notes.length) void vscode.window.showWarningMessage(notes.join(' '));
      });
      return removed;
    }),
    vscode.commands.registerCommand('portableAiBus.openSettings', async () => {
      await vscode.commands.executeCommand('workbench.action.openSettings', '@ext:local-dev.portable-ai-bus');
    }),
    vscode.commands.registerCommand('portableAiBus.openHumanGuide', async () => {
      await withWorkspaceAction(bus, async (root) => {
        const own = bus.humanInstructionsPath(root);   // without a bus there is still the guide that came with the extension
        const document = await vscode.workspace.openTextDocument(await fileExists(own) ? own : context.asAbsolutePath('HUMAN_GUIDE.md'));
        await vscode.window.showTextDocument(document);
      });
    }),
    vscode.commands.registerCommand('portableAiBus.mailboxStatus', async () => {
      await withBus(bus, async (root) => {
        const status = await mailboxFor(root).status();
        await showMarkdownDocument('AI Bus Mailbox Status', ['# Mailbox status', '', '```text', renderMailboxStatus(status), '```'].join('\n'));
        void refreshStatusBar();
      });
    }),
    vscode.commands.registerCommand('portableAiBus.mailboxInbox', async () => {
      await withBus(bus, async (root) => {
        const agent = await pickAgent(root, 'Whose waiting messages do you want to see?');
        if (!agent) {
          return;
        }
        const messages = await mailboxFor(root).inbox(agent);
        await showMarkdownDocument(
          `AI Bus Inbox (${agent})`,
          renderMessagesMarkdown(messages, `Waiting for \`${agent}\` (still unread)`)
        );
        void refreshStatusBar();
      });
    }),
    vscode.commands.registerCommand('portableAiBus.mailboxSend', async () => {
      await withBus(bus, async (root) => {
        const store = mailboxFor(root);
        const from = await pickAgent(root, 'Whose name will you send under? Replies go to that assistant.');
        if (!from) {
          return;
        }
        const to = await pickAgent(root, 'Send to');
        if (!to) {
          return;
        }
        const kind = await vscode.window.showInputBox({
          prompt: 'Message type. For work, enter task.',
          value: 'note',
          placeHolder: 'task | note | ack | finding | handoff | coordination'
        });
        if (kind === undefined) return;
        const subject = await vscode.window.showInputBox({
          prompt: 'Subject',
          placeHolder: 'One-line subject'
        });
        if (!subject?.trim()) {
          return;
        }
        const body = await vscode.window.showInputBox({
          prompt: 'Body',
          placeHolder: 'Message body'
        });
        if (!body?.trim()) {
          return;
        }
        const message = await store.send({ from, to, kind: kind.trim() || 'note', subject, body });
        void vscode.window.showInformationMessage(`Sent #${message.seq} to ${to} as ${from}. Ask ${from} for the reply.`);
        void refreshStatusBar();
      });
    }),
    vscode.commands.registerCommand('portableAiBus.mailboxClaim', async () => {
      await withBus(bus, async (root) => {
        const agent = await pickAgent(root, 'Claim as agent');
        if (!agent) {
          return;
        }
        const pathsRaw = await vscode.window.showInputBox({
          prompt: 'Paths to claim (comma-separated, workspace-relative)',
          placeHolder: 'src/foo.ts,docs/'
        });
        if (!pathsRaw?.trim()) {
          return;
        }
        const why = await vscode.window.showInputBox({
          prompt: 'Why',
          placeHolder: 'short reason'
        });
        if (why === undefined) return;
        const paths = pathsRaw
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean);
        const held = await mailboxFor(root).claim({ agent, paths, why });
        void vscode.window.showInformationMessage(
          `${agent} holds: ${held.map((claim) => claim.path).join(', ') || 'none'}`
        );
        void refreshStatusBar();
      });
    }),
    vscode.commands.registerCommand('portableAiBus.mailboxRelease', async () => {
      await withBus(bus, async (root) => {
        const agent = await pickAgent(root, 'Release claims for agent');
        if (!agent) {
          return;
        }
        const pathsRaw = await vscode.window.showInputBox({
          prompt: 'Paths to release (empty = all)',
          placeHolder: 'src/foo.ts'
        });
        if (pathsRaw === undefined) {
          return;
        }
        const paths = pathsRaw
          ?.split(',')
          .map((item) => item.trim())
          .filter(Boolean);
        const some = Boolean(paths && paths.length > 0);
        const confirmed = await vscode.window.showWarningMessage(
          some ? `Give up ${paths.join(', ')}, reserved by ${agent}?` : `Give up everything that ${agent} has reserved?`,
          { modal: true, detail: 'If it is still working on these files, someone else can now change them too.' },
          'Give Up'
        );
        if (confirmed !== 'Give Up') {
          return;
        }
        const remaining = await mailboxFor(root).release(agent, some ? paths : undefined);
        void vscode.window.showInformationMessage(
          remaining.length === 0
            ? `${agent} released all claims`
            : `${agent} still holds: ${remaining.map((claim) => claim.path).join(', ')}`
        );
        void refreshStatusBar();
      });
    }),
    vscode.commands.registerCommand('portableAiBus.runLanguageModelWorker', async () => {
      await withWorkspaceAction(bus, async (root) => {
        if (!(await bus.isInitialized(root))) {
          throw new Error('This project has no bus yet. Run "Portable AI Bus: Initialize Workspace" first.');
        }
        if (activeLmWorkers.has(root)) {
          throw new Error('A language-model worker is already running in this workspace.');
        }
        activeLmWorkers.add(root);
        try {
        const config = vscode.workspace.getConfiguration('portableAiBus');
        const enable = !config.get<boolean>('languageModelWorker.enabled', false);
        if (enable) {
          const choice = await vscode.window.showWarningMessage(
            'Enable the optional language-model worker for this workspace? It can use model quota and invoke only the bus tools and seat capabilities you grant.',
            { modal: true },
            'Enable and Run'
          );
          if (choice !== 'Enable and Run') return;
        }
        const prompt = await vscode.window.showInputBox({
          title: 'Portable AI Bus: Run LM Worker',
          prompt: 'One bounded task for the selected model',
          placeHolder: 'Read your mailbox, perform the requested checks, and report findings',
          ignoreFocusOut: true
        });
        if (!prompt?.trim()) return;
        const model = await pickLanguageModel(config);
        if (!model) return;
        const maxTurns = config.get<number>('languageModelWorker.maxTurns', 8);
        const allowedTools = config.get<string[]>('languageModelWorker.allowedTools', defaultLmWorkerTools());
        const grantedCapabilities = (await new CapabilityRunner(root).list())
          .filter((item) => (item.allowedSeats ?? []).some((seat) => seat === '*' || seat === LM_WORKER_SEAT))
          .map((item) => item.id);
        const confirmed = await vscode.window.showWarningMessage(
          `Run ${model.name} as the isolated ${LM_WORKER_SEAT} seat?`,
          {
            modal: true,
            detail: [
              `Provider/model: ${model.vendor} / ${model.id}`,
              `Private tools: ${allowedTools.join(', ') || 'none'}`,
              `Granted capabilities: ${grantedCapabilities.join(', ') || 'none'}`,
              `Bound: ${maxTurns} model turns and 2 minutes. Model and tool use may consume provider quota and send tool results to that provider.`
            ].join('\n')
          },
          'Run'
        );
        if (confirmed !== 'Run') return;
        if (enable) await config.update('languageModelWorker.enabled', true, vscode.ConfigurationTarget.Workspace);
          const result = await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: `Portable AI Bus: ${model.name}`, cancellable: true },
            async (_progress, token) => runVscodeLmWorker({
              root,
              seat: LM_WORKER_SEAT,
              model,
              prompt,
              allowedTools,
              maxTurns,
              onStopped: (reason, partial) => showMarkdownDocument('Worker stopped', [reason, partial].join('\n\n')),
              token
            })
          );
          await showMarkdownDocument(
            'Portable AI Bus LM Worker Result',
            [`# Language-model worker result`, '', result.text, '', `---`, `Model: \`${result.model.vendor}\` / \`${result.model.id}\`  `,
              `Turns: ${result.turns}; tool calls: ${result.toolCalls}`].join('\n')
          );
        } finally {
          activeLmWorkers.delete(root);
        }
      });
    }),
    vscode.commands.registerCommand('portableAiBus.startHarness', async () => {
      await withWorkspaceAction(bus, async (root) => {
        if (!(await bus.isInitialized(root))) throw new Error('This project has no bus yet. Run "Portable AI Bus: Initialize Workspace" first.');
        if (await bus.isSuspended(root)) throw new Error("The bus files are put away. Run Portable AI Bus: Bring the Bus's Files Back first.");
        const port = vscode.workspace.getConfiguration('portableAiBus').get<number>('harness.port', 0);
        const result = await harnessManager.start(root, port);
        await bus.rememberServer(root, true);
        void refreshStatusBar();
        if (result.started) {
          void vscode.window.showInformationMessage(
            "This starts only the server. For background workers, run Portable AI Bus: Stop This Window's Server, then ask your assistant to start the bus."
          );
        } else {
          void vscode.window.showInformationMessage('The server is already running in this window.');
        }
      });
    }),
    vscode.commands.registerCommand('portableAiBus.stopHarness', async () => {
      await withWorkspaceAction(bus, async (root) => {
        await bus.rememberServer(root, false);
        if (await harnessManager.stop(root)) {
          void vscode.window.showInformationMessage('This window’s server has stopped. To stop background workers too, tell your assistant “End the bus in this project.”');
        } else {
          void vscode.window.showInformationMessage('This window didn’t start the server. Tell your assistant “End the bus in this project.”');
        }
      });
    }),
    vscode.commands.registerCommand('portableAiBus.showHarnessStatus', async () => {
      await withWorkspaceAction(bus, async (root) => {
        await showMarkdownDocument('Portable AI Bus Harness Status', await renderHarnessRuntimeStatus(root, harnessManager.owns(root)));
      });
    }),
    vscode.commands.registerCommand('portableAiBus.configureHalting', async () => {
      await withBus(bus, async (root) => {
        const store = mailboxFor(root);
        const current = await store.status();
        const step = await vscode.window.showQuickPick(
          [{ label: 'Pause', value: true }, { label: 'Continue', value: false }],
          { title: 'After a structured step completion', placeHolder: current.haltPolicy.onStepCompletion ? 'Currently: Pause' : 'Currently: Continue' }
        );
        if (!step) return;
        const goal = await vscode.window.showQuickPick(
          [{ label: 'Pause', value: true }, { label: 'Continue', value: false }],
          { title: 'After structured goal completion', placeHolder: current.haltPolicy.onGoalCompletion ? 'Currently: Pause' : 'Currently: Continue' }
        );
        if (!goal) return;
        const atRaw = await vscode.window.showInputBox({
          title: 'Explicit round checkpoints',
          prompt: 'Comma-separated positive rounds; empty disables explicit checkpoints',
          value: current.haltPolicy.atRounds.join(',')
        });
        if (atRaw === undefined) return;
        const atRounds = atRaw.trim() ? parsePositiveRoundList(atRaw) : [];
        const everyRaw = await vscode.window.showInputBox({
          title: 'Recurring round checkpoint',
          prompt: 'Pause every N rounds; zero disables (for example 12)',
          value: String(current.haltPolicy.everyRounds ?? 0),
          validateInput: (value) => /^\d+$/.test(value.trim()) ? undefined : 'Enter zero or a positive integer.'
        });
        if (everyRaw === undefined) return;
        const state = await store.configureHalting({
          onStepCompletion: step.value,
          onGoalCompletion: goal.value,
          atRounds,
          everyRounds: Number(everyRaw) || null
        });
        const policy = state.haltPolicy;
        const pauses = [
          policy.onGoalCompletion && 'when a goal is complete',
          policy.onStepCompletion && 'when a step is complete',
          policy.atRounds.length > 0 && 'at round ' + policy.atRounds.join(', '),
          policy.everyRounds && 'every ' + policy.everyRounds + (policy.everyRounds === 1 ? ' round' : ' rounds')
        ].filter(Boolean);
        void vscode.window.showInformationMessage(
          pauses.length ? `Saved. The bus pauses ${pauses.join(', ')}.` : 'Saved. Automatic pauses are off.'
        );
      });
    }),
    vscode.commands.registerCommand('portableAiBus.completeStep', async () => {
      await withBus(bus, async (root) => {
        const actor = await pickAgent(root, 'Agent completing this step');
        if (!actor) return;
        const summary = await vscode.window.showInputBox({ title: 'Step completion summary', prompt: 'What was completed and verified?' });
        if (!summary?.trim()) return;
        const evidenceRaw = await vscode.window.showInputBox({ title: 'Step evidence', prompt: 'Optional comma-separated tests, commits, or receipt IDs' });
        if (evidenceRaw === undefined) return;
        const event = await mailboxFor(root).complete({ scope: 'step', actor, summary, evidence: splitCommaList(evidenceRaw) });
        void vscode.window.showInformationMessage(`The step is recorded${event.halted ? ', and the bus is paused. Run "Portable AI Bus: Continue the Bus" to go on' : ''}.`);
      });
    }),
    vscode.commands.registerCommand('portableAiBus.completeGoal', async () => {
      await withBus(bus, async (root) => {
        const summary = await vscode.window.showInputBox({ title: 'Goal completion summary', prompt: 'State the evidence proving the overall goal is complete' });
        if (!summary?.trim()) return;
        const evidenceRaw = await vscode.window.showInputBox({ title: 'Goal evidence', prompt: 'Comma-separated tests, commits, PRs, or receipt IDs' });
        if (evidenceRaw === undefined) return;
        const confirmed = await vscode.window.showWarningMessage('Record overall goal completion?', { modal: true, detail: `${summary}\n\nThis also pauses the bus, unless you changed that under "When to Pause".` }, 'Complete Goal');
        if (confirmed !== 'Complete Goal') return;
        const event = await mailboxFor(root).complete({ scope: 'goal', actor: 'operator', summary, evidence: splitCommaList(evidenceRaw) });
        void vscode.window.showInformationMessage(`The goal is recorded${event.halted ? ', and the bus is paused. Run "Portable AI Bus: Continue the Bus" to go on' : ''}.`);
      });
    }),
    vscode.workspace.onDidSaveTextDocument(() => {
      void refreshStatusBar();
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('portableAiBus')) {
        if (event.affectsConfiguration('portableAiBus.reminders')) restartReminderTimer();
        if (event.affectsConfiguration('portableAiBus.workflow')) {
          workflowSync = workflowSync.then(async () => {
            const selected = await bus.getWorkspaceRoot().catch(() => undefined);
            for (const folder of vscode.workspace.workspaceFolders ?? []) {
              if (folder.uri.fsPath !== selected) continue;
              const root = folder.uri.fsPath;
              if (!(await bus.isInitialized(root)) || await bus.isSuspended(root)) continue;
              const ownedHarness = harnessManager.owns(root);
              const externalEndpoint = !ownedHarness && await fileExists(path.join(root, '.ai-bus', 'runtime', 'harness', 'endpoint.json'));
              if (ownedHarness) await harnessManager.stop(root);
              await bus.installOverlay(root);
              if (ownedHarness) {
                const port = vscode.workspace.getConfiguration('portableAiBus', folder.uri).get<number>('harness.port', 0);
                await harnessManager.start(root, port);
              } else if (externalEndpoint) {
                void vscode.window.showWarningMessage('Portable AI Bus workflow seats changed. Restart the external workspace harness to provision credentials for newly assigned seats.');
              }
            }
          }).catch((error) => {
            void vscode.window.showErrorMessage(`Could not synchronize Portable AI Bus workflow seats: ${asErrorMessage(error)}`);
          });
        }
        void refreshStatusBar();
      }
    }),
    vscode.workspace.onDidChangeWorkspaceFolders((event) => {
      for (const removed of event.removed) {
        const root = removed.uri.fsPath;
        if (harnessManager.owns(root)) void harnessManager.stop(root);
        reminderTracker.reset(root);
      }
      void refreshStatusBar();
    }),
    mailboxWatcher.onDidCreate(() => { void refreshStatusBar(); void checkReminders(); }),
    mailboxWatcher.onDidChange(() => { void refreshStatusBar(); void checkReminders(); }),
    mailboxWatcher.onDidDelete(() => void refreshStatusBar())
  );

  if (vscode.chat?.createChatParticipant) {
  const participant = vscode.chat.createChatParticipant('portable-ai-bus.assistant', async (request, _chatContext, stream) => {
    try {
      const root = await bus.getWorkspaceRoot(true);
      const action = parseChatAction(request);
      await handleChatAction(bus, root, action, stream);
      void refreshStatusBar();
    } catch (error) {
      stream.markdown(asMarkdownError(error));
    }
  });
  participant.iconPath = new vscode.ThemeIcon('hubot');
  context.subscriptions.push(participant);
  }

  if (bus.getConfiguration().autoInitializeOnOpen) {
    void maybeOfferInitialization(bus);
  }
  {
    void (async () => {
      const root = await bus.getWorkspaceRoot().catch(() => undefined);   // no folder is open: nothing to start
      if (!root || !(bus.serverWanted(root) || vscode.workspace.getConfiguration('portableAiBus').get<boolean>('harness.autoStart', false))) return;
      try {
        if (await bus.isInitialized(root) && !(await bus.isSuspended(root))) {
          await vscode.commands.executeCommand('portableAiBus.startHarness');
        }
      } catch (error) {
        void vscode.window.showErrorMessage(asErrorMessage(error));   // nobody clicked, so VS Code shows nothing by itself
      }
    })();
  }

  restartReminderTimer();
  void checkReminders();
  void refreshStatusBar();
}

export async function deactivate() {
  await harnessManager.stopAll();
}

async function pickLanguageModel(config: vscode.WorkspaceConfiguration) {
  const vendor = config.get<string>('languageModelWorker.vendor', '').trim();
  const id = config.get<string>('languageModelWorker.modelId', '').trim();
  if ((vendor && !id) || (!vendor && id)) {
    throw new Error('Configure both languageModelWorker.vendor and languageModelWorker.modelId, or leave both empty to choose interactively.');
  }
  if (vendor && id) {
    const exact = await vscode.lm.selectChatModels({ vendor, id });
    if (exact.length !== 1) throw new Error(`Expected one configured model for vendor=${vendor} id=${id}; found ${exact.length}.`);
    return exact[0];
  }
  const models = await vscode.lm.selectChatModels();
  if (models.length === 0) {
    throw new Error('VS Code has no AI model available. Only this extra worker needs one, for example from GitHub Copilot. The bus works without it.');
  }
  const picked = await vscode.window.showQuickPick(
    models.map((model) => ({
      label: model.name,
      description: `${model.vendor} · ${model.family}`,
      detail: model.id,
      model
    })),
    { title: 'Select the exact model for this bounded run', matchOnDescription: true, matchOnDetail: true }
  );
  if (!picked) return undefined;
  await Promise.all([
    config.update('languageModelWorker.vendor', picked.model.vendor, vscode.ConfigurationTarget.Workspace),
    config.update('languageModelWorker.modelId', picked.model.id, vscode.ConfigurationTarget.Workspace)
  ]);
  return picked.model;
}

function defaultLmWorkerTools() {
  return [
    'mailbox_status', 'mailbox_inbox', 'mailbox_read', 'mailbox_send',
    'mailbox_claim', 'mailbox_release', 'capability_list', 'capability_run'
  ];
}

function splitCommaList(value: string) {
  return value.split(',').map((item) => item.trim()).filter(Boolean);
}

function parsePositiveRoundList(value: string) {
  const rounds = splitCommaList(value).map((item) => Number(item));
  if (rounds.some((round) => !Number.isSafeInteger(round) || round < 1)) throw new Error('Round checkpoints must be positive integers.');
  return rounds;
}

async function serverRunning(root: string, owned: boolean) {
  if (owned) return true;
  const endpoint = await fs.readFile(path.join(root, '.ai-bus/runtime/harness/endpoint.json'), 'utf8')
    .then(text => JSON.parse(text)).catch(() => undefined);
  return !!endpoint && lockOwnerAlive({ pid: endpoint.pid });
}

async function renderHarnessRuntimeStatus(root: string, ownedByWindow: boolean) {
  const runtime = path.join(root, '.ai-bus', 'runtime', 'harness');
  const readJson = async (name: string) => JSON.parse(await fs.readFile(path.join(runtime, name), 'utf8')) as Record<string, unknown>;
  const endpoint = await readJson('endpoint.json').catch(() => undefined);
  const leases = await readJson('leases.json').catch(() => undefined);
  if (!endpoint || !(ownedByWindow || lockOwnerAlive({ pid: endpoint.pid }))) {
    return ['# Server and workers', '', endpoint ? 'The server is not running. It ended without tidying up. Start it again, and it does that itself.' : 'The server is not running.', '',
      `Owned by this VS Code window: **${ownedByWindow ? 'yes (starting/stopping)' : 'no'}**`].join('\n');
  }
  const staleAfterMs = Number(leases?.staleAfterMs);
  const leaseRows = Array.isArray((leases as { leases?: unknown[] } | undefined)?.leases)
    ? ((leases as { leases: Array<Record<string, unknown>> }).leases).map((lease) => {
      const lastSeen = String(lease.lastWakeAt ?? lease.lastHeartbeatAt ?? '');
      const live = Number.isFinite(staleAfterMs) && lastSeen && Date.now() - Date.parse(lastSeen) <= staleAfterMs;
      return `| ${String(lease.seat)} | ${String(lease.clientId)} | ${live ? 'live' : 'stale'} | ${String(lease.lastHeartbeatAt ?? '—')} | ${String(lease.lastWakeAt ?? '—')} |`;
    })
    : [];
  return [
    '# Server and workers', '',
    'The server is running. The table shows when each worker last checked in.', '',
    '## For your assistant', '',
    `- Endpoint: \`${String(endpoint.host)}:${String(endpoint.port)}\``,
    `- Instance: \`${String(endpoint.instanceId)}\``,
    `- PID: \`${String(endpoint.pid)}\``,
    `- Owned by this VS Code window: **${ownedByWindow ? 'yes' : 'no'}**`,
    `- Lease file state: **${String(leases?.state ?? 'unavailable')}**`,
    '- Worker state is advisory heartbeat freshness, not proof that a worker is processing or progressing.', '',
    '| Seat | Client | Advisory state | Last heartbeat | Last wake |',
    '|---|---|---|---|---|',
    ...(leaseRows.length > 0 ? leaseRows : ['| — | — | — | — | — |'])
  ].join('\n');
}

/** A bus that is paused already keeps its reason. */
async function pause(root: string) {
  const store = mailboxFor(root);
  if (!(await store.status()).halted) await store.halt('Paused by the owner in VS Code', { force: true, by: 'operator' });
}

/** An existing bus only gets the new task. Its other files stay as they are. */
export function nodeAdvice(version: string) {
  if (!/^v\d+\./.test(version)) return 'VS Code could not find Node.js. Install Node.js 22 or newer from nodejs.org and restart VS Code.';
  if (Number(version.split('.')[0].slice(1)) < 22) return 'Update Node.js to version 22 or newer and restart VS Code.';
  return '';
}

async function explainStart(root: string, installed: boolean) {
  const localGit = installed && await fs.stat(path.join(root, '.git', 'info')).then(entry => entry.isDirectory()).catch(() => false);
  const prefix = installed ? 'The bus is set up in this project. ' + (localGit ? '' : 'Check the files in docs before committing. ') : '';
  const leases = await fs.readFile(path.join(root, '.ai-bus', 'runtime', 'harness', 'leases.json'), 'utf8')
    .then(text => JSON.parse(text)).catch(() => undefined);
  const active = leases?.state === 'running' && leases.leases?.some((l: {lastHeartbeatAt: string}) =>
    Date.now() - Date.parse(l.lastHeartbeatAt) <= leases.staleAfterMs);
  const version = await new Promise<string>(resolve => execFile('node', ['--version'],
    { timeout: 3000, windowsHide: true, cwd: process.execPath.substring(0, process.execPath.lastIndexOf(path.sep)) },
    (error, stdout) => resolve(error ? '' : stdout.trim())));
  const advice = nodeAdvice(version);
  const message = prefix + (advice || (active ? 'A worker checked in recently.' : 'This step started no background workers.'));
  const note = message + (!active && !advice ? ' Ask your assistant to start the bus in this project.' : '');
  if (active || advice) void vscode.window.showInformationMessage(note);
  else void vscode.window.showInformationMessage(note, 'Copy the Request').then(choice => {
    if (choice) void vscode.env.clipboard.writeText('Start the bus and connect to your seat. Nobody works in the background.');
  });
  return note;
}

async function startTask(bus: WorkspaceBus, root: string, task: { task: string; goal?: string; validation?: string }) {
  await (await bus.isInitialized(root) ? bus.initTask(root, task) : bus.initializeWorkspace(root, task));
}

async function readStaleWorkerSeats(root: string) {
  const leasesPath = path.join(root, '.ai-bus', 'runtime', 'harness', 'leases.json');
  const value = await fs.readFile(leasesPath, 'utf8').then((text) => JSON.parse(text) as {
    state?: string;
    staleAfterMs?: number;
    leases?: Array<{ seat?: string; lastHeartbeatAt?: string; lastWakeAt?: string }>;
  }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  if (!value) return [];
  if (value.state !== 'running' || !Number.isFinite(value.staleAfterMs) || !Array.isArray(value.leases)) return [];
  const staleAfterMs = Number(value.staleAfterMs);
  const now = Date.now();
  const seen = new Set<string>();
  const live = new Set<string>();
  for (const lease of value.leases) {
    if (!lease.seat) continue;
    seen.add(lease.seat);
    const timestamp = lease.lastWakeAt ?? lease.lastHeartbeatAt;
    if (timestamp && now - Date.parse(timestamp) <= staleAfterMs) live.add(lease.seat);
  }
  return [...seen].filter((seat) => !live.has(seat)).sort();
}

async function handleChatAction(
  bus: WorkspaceBus,
  root: string,
  action: ChatAction,
  stream: vscode.ChatResponseStream
) {
  if (!['help', 'instructions', 'settings', 'init', 'start', 'resume', 'remove', 'removeHint'].includes(action.kind)) await needBus(bus, root);
  switch (action.kind) {
    case 'help':
      stream.markdown(helpText());
      return;
    case 'instructions':
      await vscode.commands.executeCommand('portableAiBus.openHumanGuide');
      stream.markdown('Opened the human instructions file for this workspace.');
      return;
    case 'settings':
      await vscode.commands.executeCommand('portableAiBus.openSettings');
      stream.markdown('Opened Portable AI Bus settings.');
      return;
    case 'init':
      await bus.initializeWorkspace(root);
      stream.markdown(await explainStart(root, true));
      return;
    case 'status':
      stream.markdown(['```text', bus.renderStatus(await bus.getStatus(root)), '```'].join('\n'));
      return;
    case 'prompt':
      stream.markdown(['```text', await bus.getPrompt(root), '```'].join('\n'));
      return;
    case 'suspend':
      await bus.rememberServer(root, false);
      await harnessManager.stop(root);
      await bus.suspend(root);
      stream.markdown('The instruction files of the bus are put away. This doesn\'t pause the work, and nothing was deleted.');
      return;
    case 'resume':
      await bus.resume(root);
      stream.markdown('The instruction files of the bus are back.');
      return;
    case 'pauseBus':
      await pause(root);
      stream.markdown(PAUSED_TEXT);
      return;
    case 'continueBus':
      await mailboxFor(root).resume();
      stream.markdown('The bus continues.');
      return;
    case 'remove':
      // The same question as in the Command Palette: nothing is deleted without a click on "Delete the Bus".
      stream.markdown((await vscode.commands.executeCommand<boolean>('portableAiBus.remove'))
        ? 'Portable AI Bus removed from this workspace.'
        : 'Nothing was removed.');
      return;
    case 'removeHint':
      stream.markdown('Nothing was removed. To remove the bus from this workspace, use `/remove`. It asks you first, because it deletes the messages for good. To stop for a while and keep everything, use `/pause`.');
      return;
    case 'setPhase':
      await bus.setPhase(root, action.phase);
      stream.markdown(['```text', bus.renderStatus(await bus.getStatus(root)), '```'].join('\n'));
      return;
    case 'start':
      await startTask(bus, root, {
        task: action.task,
        goal: action.goal,
        validation: action.validation
      });
      stream.markdown(
        [
          `Saved task: **${escapeMarkdown(action.task)}**`,
          '',
          'Paste the following request into your assistant’s chat. No assistant has received it yet.', escapeMarkdown(taskRequest(action.task, action.goal, action.validation)),
          action.goal ? `Goal: ${escapeMarkdown(action.goal)}` : '',
          '```text',
          bus.renderStatus(await bus.getStatus(root)),
          '```'
        ]
          .filter(Boolean)
          .join('\n')
      );
      return;
    case 'mailboxStatus': {
      const status = await mailboxFor(root).status();
      stream.markdown(['```text', renderMailboxStatus(status), '```'].join('\n'));
      return;
    }
    case 'mailboxInbox': {
      const agent = action.agent || (await pickAgent(root, 'Inbox for which agent?'));
      if (!agent) {
        stream.markdown('No agent selected.');
        return;
      }
      const messages = await mailboxFor(root).inbox(agent);
      stream.markdown(new vscode.MarkdownString().appendText(renderMessagesMarkdown(messages, `Waiting for \`${agent}\` (still unread)`)));
      return;
    }
    case 'mailboxSend':
      await vscode.commands.executeCommand('portableAiBus.mailboxSend');
      stream.markdown('Opened **Mailbox: Send Message** (Command Palette flow).');
      return;
    case 'mailboxClaim':
      await vscode.commands.executeCommand('portableAiBus.mailboxClaim');
      stream.markdown('Opened **Mailbox: Claim Paths**.');
      return;
    case 'mailboxRelease':
      await vscode.commands.executeCommand('portableAiBus.mailboxRelease');
      stream.markdown('Opened **Mailbox: Release Claims**.');
      return;
  }
}

function mailboxFor(root: string) {
  return new MailboxStore(root);
}

/** Only those who have a place on the bus: anyone else is refused anyway. */
async function pickAgent(root: string, title: string): Promise<string | undefined> {
  const { agents } = await mailboxFor(root).status();
  return vscode.window.showQuickPick(agents, { title, placeHolder: title });
}

function renderMailboxStatus(status: MailboxStatus) {
  const unread = Object.entries(status.unread)
    .map(([agent, count]) => `  ${agent}: ${count}`)
    .join('\n');
  const claims = Object.entries(status.claims)
    .map(([agent, held]) => {
      if (held.length === 0) {
        return `  ${agent}: (none)`;
      }
      return held.map((claim) => `  ${agent}: ${claim.path} — ${claim.why || '(no reason)'}`).join('\n');
    })
    .join('\n');
  const commit = status.workspaceCommit
    ? `${status.workspaceCommit.sha.slice(0, 12)}${status.workspaceCommit.dirty ? ' (dirty)' : ''}`
    : '<not a git repo>';

  return [
    ...(status.queueView
      ? [
          `queue     ${status.queueView.hot} / ${status.queueView.maxHot} hot · archived ${status.queueView.archived}`,
          `unread    per seat vs cap ${status.queueView.maxUnreadPerSeat}: ${Object.entries(status.queueView.unread).map(([agent, count]) => `${agent} ${count}`).join(', ') || '(none)'}`
        ]
      : []),
    `messages  ${status.round} sent (informational, not a limit)`,
    `halted    ${status.halted}${status.stopReason ? ` — ${status.stopReason}` : ''}`,
    `agents    ${status.agents.join(', ') || '(none)'}`,
    `commit    ${commit}`,
    'unread',
    unread || '  (none)',
    'claims',
    claims || '  (none)'
  ].join('\n');
}

function renderMessagesMarkdown(messages: BusMessage[], heading: string) {
  if (messages.length === 0) {
    return [`# ${heading}`, '', '_No unread messages._'].join('\n');
  }
  const blocks = messages.map((message) => {
    const commit = message.workspaceCommit
      ? `${message.workspaceCommit.sha.slice(0, 12)}${message.workspaceCommit.dirty ? ' (dirty)' : ''}`
      : 'n/a';
    return [
      `## #${message.seq} ${message.from} → ${message.to} [${message.kind}]`,
      '',
      `**${escapeMarkdown(message.subject)}**`,
      '',
      `- round: ${message.round}`,
      `- commit: \`${commit}\``,
      `- at: ${message.createdAt}`,
      '',
      message.body.trim(),
      ''
    ].join('\n');
  });
  return [`# ${heading}`, '', ...blocks].join('\n');
}

/** VS Code shows the error of a command by itself, so it is only put into plain words here. */
async function withWorkspaceAction(bus: WorkspaceBus, action: (root: string) => Promise<void>) {
  try {
    await action(await bus.getWorkspaceRoot(true));
  } catch (error) {
    throw new Error(asErrorMessage(error), { cause: error });
  }
}

/** For everything that means nothing without a bus. Some of it would even leave a stray folder behind. */
const withBus = (bus: WorkspaceBus, action: (root: string) => Promise<void>) => withWorkspaceAction(bus, async (root) => {
  await needBus(bus, root);
  await action(root);
});

async function needBus(bus: WorkspaceBus, root: string) {
  if (!(await bus.isInitialized(root))) throw new Error('This project has no bus yet. Run "Portable AI Bus: Initialize Workspace" to set it up.');
}

async function fileExists(candidate: string) {
  try {
    await fs.access(candidate);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

const pages = new Map<string, string>();
const pageChanges = new vscode.EventEmitter<vscode.Uri>();

async function showMarkdownDocument(title: string, content: string) {
  const uri = vscode.Uri.from({ scheme: 'portable-ai-bus', path: '/' + title + '.txt' });
  pages.set(uri.toString(), content.replace(/command:/gi, 'command∶') + '\n\nRead at ' + new Date().toLocaleString());
  pageChanges.fire(uri);
  const document = await vscode.workspace.openTextDocument(uri);
  await vscode.window.showTextDocument(document, { preview: true });
}

async function maybeOfferInitialization(bus: WorkspaceBus, project?: string) {
  try {
    const root = project ?? await bus.getWorkspaceRoot();
    if (await bus.isInitialized(root)) {
      return;
    }

    const choice = await vscode.window.showInformationMessage(
      'This project has no bus yet. Set it up now?',
      'Set Up'
    );
    if (choice === 'Set Up') {
      await vscode.commands.executeCommand('portableAiBus.initializeWorkspace');
    }
  } catch {
    return;
  }
}

function helpText() {
  return [
    '# Portable AI Bus',
    '',
    'Use `@ai-bus` with one of these basic instruction commands:',
    '',
    '- `instructions`',
    '- `initialize the bus for this repo`',
    '- `start task: Fix auth timeout goal: Keep tests green validation: npm test`',
    '- `show status`',
    '- `show next prompt`',
    `- \`set phase to ${PHASES[3]}\``,
    '- `pause the bus` and `continue the bus`',
    '- `suspend the bus` and `resume the bus` (put its instruction files away, bring them back; the work goes on)',
    '- `/remove` (asks first; it deletes the bus and its messages)',
    '- `open settings`',
    '',
    '## Multi-agent mailbox',
    '',
    '- `mailbox status` — rounds, unread, claims',
    '- `inbox for grok`: its waiting messages, which stay unread (also `/inbox grok`)',
    '- `send message` — Command Palette send flow',
    '- `claim` / `release claims` — path claims',
    '',
    'Agents can also use the staged CLI:',
    '',
    '```bash',
    'node .ai-bus/bin/mailbox.js status',
    'node .ai-bus/bin/mailbox.js read --for grok',
    'node .ai-bus/bin/mailbox.js send --from grok --to codex --kind note --subject "..." --body "..."',
    'node .ai-bus/bin/mailbox.js claim --agent grok --paths src/foo.ts --why "reason"',
    'node .ai-bus/bin/mailbox.js release --agent grok',
    '```',
    '',
    'Providers: **codex**, **claude**, **grok** (see `providers/providers.json`).'
  ].join('\n');
}

function asErrorMessage(error: unknown) {
  return plainError(plainMessage(error));
}

function asMarkdownError(error: unknown) {
  return `**Portable AI Bus error**\n\n${escapeMarkdown(asErrorMessage(error))}`;
}

function escapeMarkdown(value: string) {
  return value.replace(/[\\`*_{}[\]()#+\-.!]/g, '\\$&');
}
