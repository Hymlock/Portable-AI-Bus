/** Words for a person who works in VS Code and has no terminal open. Nothing here needs VS Code itself. */

const order = (verbs: string) => new RegExp(`^(please )?(${verbs}) (the |this )?(workspace )?bus( (for|in|from) this (repo|project|workspace))?[ .!]*$`);
const ORDERS = [
  [order('init|initialize|install|set ?up'), 'init'],
  [order('pause'), 'pauseBus'],
  [order('continue'), 'continueBus'],
  [order('suspend'), 'suspend'],
  [order('resume|restore'), 'resume']
] as const;

/** An order counts only as a whole sentence. "How do I pause the bus?" and "Can I continue tomorrow?" are questions. */
export function busOrder(prompt: string) {
  const text = prompt.trim().toLowerCase().replace(/\s+/g, ' ');
  return ORDERS.find(([pattern]) => pattern.test(text))?.[1];
}

const TEXTS: Array<[RegExp, (found: RegExpExecArray) => string]> = [
  [/^Open a folder first/, () => 'Open the folder of your project first: File, Open Folder.'],
  [/^Missing required AI Bus file: (.+)$/, (found) => `A file of the bus is missing: ${found[1]}. Run "Portable AI Bus: Initialize Workspace" to put it back. Your other files stay as they are.`],
  [/^Portable AI Bus is suspended\.|^Resume or remove the suspended overlay/, () => 'The files of the bus are put away. Run "Portable AI Bus: Bring the Bus\'s Files Back".'],
  [/^BUS HALTED: ([\s\S]+)$/, (found) => `The bus is paused: ${found[1]}. So this was refused. Run "Portable AI Bus: Continue the Bus" when you are ready.`],
  [/^A harness server already owns this workspace \(PID (\d+)\)/, (found) => `The server of the bus already runs in another window or program (process ${found[1]}). You need only one.`],
  [/^External overlay ownership evidence is missing/, () => 'The bus can\'t tell which files here are its own, so it changed nothing. Run "Portable AI Bus: Initialize Workspace" once, then try again.'],
  [/^Another process \((\d+)\) owns the overlay/, (found) => `Another window is changing the bus right now (process ${found[1]}). Try again in a moment.`],
  [/^Refusing to overwrite a file created while suspended: (.+)$/, (found) => `"${found[1]}" was created while the files of the bus were put away. Rename or move it, then try again. Nothing was overwritten.`],
  [/^(\S+) is not a seat \(.+?\)\. Seated: (.*?)\. /, (found) => `"${found[1]}" has no place on this bus. Choose one of these: ${found[2]}.`],
  [/^Claim refused: --why is required/, () => 'Say in a few words what you reserve it for. Nothing was reserved.'],
  [/^Claim refused: path\(s\) do not exist in the workspace: (.+)\. No claim was recorded\.$/, (found) => `This doesn't exist in the project: ${found[1]}. Nothing was reserved.`]
];

/** The bus's own errors speak to assistants. A text that isn't listed stays as it is. */
export function plainError(message: string): string {
  for (const [pattern, text] of TEXTS) {
    const found = pattern.exec(message);
    if (found) return text(found);
  }
  return message;
}

export function taskRequest(task: string, goal?: string, validation?: string): string {
  return [
    'Please do this task in this project. ' + task,
    goal && 'The task is done when ' + goal,
    validation && 'Check it with ' + validation,
    'If other assistants are on the bus, give them their parts through it.'
  ].filter(Boolean).join('\n');
}
