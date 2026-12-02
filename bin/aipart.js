#!/usr/bin/env node
import { main } from '../lib/cli/main.js';
import { stopped } from '../lib/cli/prompts.js';
import { currentShell } from '../lib/ui/index.js';

main()
  .catch((e) => {
    if (stopped(e)) return;
    process.exitCode = 1;
    return e;
  })
  .then((error) => {
    currentShell().close?.();
    if (error instanceof Error) console.error(error.message);
  });
