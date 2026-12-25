/** A test worker without any AI: it answers every message with its subject. */
const fs = require('node:fs');
const path = require('node:path');

const sourceTree = path.join(__dirname, '..', 'dist', 'brain', 'cli.js');
module.exports = require(fs.existsSync(sourceTree) ? sourceTree : path.join(__dirname, '..', 'bin', 'brain', 'cli.js')).echoBrain;
