const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REPO = path.resolve(__dirname, '..', '..');

/**
 * The real scripts in a temporary folder. Only two things are stand-ins: the list of running
 * programs comes from a file, and the worker program is empty. So no query and no assistant.
 */
module.exports = function scriptStage(t, scripts) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pab-stage-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  const file = (relative) => path.join(root, relative);
  const write = (relative, text) => {
    fs.mkdirSync(path.dirname(file(relative)), { recursive: true });
    fs.writeFileSync(file(relative), text);
  };
  const real = (...parts) => JSON.stringify(path.join(REPO, ...parts));
  write('stage/bin/harness.js', `module.exports = require(${real('dist', 'harness.js')});`);
  write('stage/bin/brain/cli.js', '');
  write('stage/scripts/bus-processes.js', `
    const rows = JSON.parse(require('node:fs').readFileSync(${JSON.stringify(file('programs.json'))}, 'utf8'));
    module.exports = { ...require(${real('scripts', 'bus-processes.js')}), listNodeProcesses() {
      if (rows === null) throw new Error('Cannot inspect Node processes safely: stand-in');
      return rows;
    } };`);
  for (const name of scripts) {
    fs.copyFileSync(path.join(REPO, 'scripts', name), file(`stage/scripts/${name}`));
  }
  return {
    root, file, write,
    json: (relative, value) => write(relative, JSON.stringify(value)),
    /** The running programs as the scripts will see them. null: the list can't be read. */
    programs: (rows) => write('programs.json', JSON.stringify(rows)),
    run: (name, options) => spawnSync(process.execPath, [file(`stage/scripts/${name}`), '--root', root, ...options],
      { encoding: 'utf8', windowsHide: true, timeout: 20_000 })
  };
};
