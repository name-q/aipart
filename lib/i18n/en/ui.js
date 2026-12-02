export default {
  cancelled: 'Cancelled',
  needTerminal: 'Run this in an interactive terminal, or pass the options as command arguments',
  required: 'Enter a value',
  pickRequired: 'Select at least one',
  pickInstructions: '↑↓ move · space select · enter confirm',
  tagline: 'Team AI rules and checks',
  pressAnyKey: 'Press any key to continue',
  step: 'Step {index}/{total} · {label}',
  stepSkipped: ' (done last time)',
  search: 'Search: {query}',
  total: '  {count} items',
  noMatch: '  No matching options',
  yes: ' Yes ',
  no: ' No ',
  keys: {
    interrupt: 'ctrl+c interrupt',
    search: 'type to search  ↑↓ select  ⏎ confirm  esc back',
    choose: '↑↓ select  ⏎ confirm  esc back',
    pick: '↑↓ move  space select  ⏎ confirm',
    confirm: '←→ switch  y/n  ⏎ confirm',
    input: '⏎ confirm  esc back',
  },
  interrupt: {
    exited:
      'Interrupted. Completed steps are kept; run the same task again to continue from the first unfinished step.',
    title: 'Waiting for AI',
    body: 'Press ctrl+c again to exit now. Completed steps are kept.',
  },
  chip: {
    error: 'block',
    warn: 'warn',
    off: 'off',
  },
  logo: {
    badSize: 'width and openness must be finite numbers',
    badDuration: 'duration must be greater than 0',
  },
};
