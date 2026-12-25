#!/usr/bin/env node
require('./bus-restart').stopOnly().catch(error => {
  console.error('bus-down FAILED: ' + error.message);
  process.exitCode = 1;
});
