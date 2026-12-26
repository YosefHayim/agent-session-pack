import { allProviders } from '../providers/all.js';
import { type CommandExit, EXIT_CODES } from '../shared/exit-codes.js';
import { writeJsonReport } from '../shared/json-output.js';

const ONE_OFF_COMMAND = 'npx --yes agent-session-pack';

const COMMANDS = {
  humanSetup: ONE_OFF_COMMAND,
  doctor: `${ONE_OFF_COMMAND} doctor --json`,
  scan: `${ONE_OFF_COMMAND} scan --json`,
  check: `${ONE_OFF_COMMAND} check --json`,
  dryRunPack: `${ONE_OFF_COMMAND} pack --all-providers --older-than 7d --dry-run --json`,
  maxPreview: `${ONE_OFF_COMMAND} pack --max --dry-run --json`,
  applyPack: `${ONE_OFF_COMMAND} pack --all-providers --older-than 7d --apply --yes --json`,
  applyUnpack: `${ONE_OFF_COMMAND} unpack --all-providers --apply --yes --json`,
  restoreOne: `${ONE_OFF_COMMAND} restore <selector> --json`,
  openSession: `${ONE_OFF_COMMAND} open --provider codex <session-id> --json`,
  ensureRestored: `${ONE_OFF_COMMAND} ensure-restored --provider codex <session-id> --json`,
  maintain: `${ONE_OFF_COMMAND} maintain --apply --yes --json`,
  lifecycleEnable: `${ONE_OFF_COMMAND} lifecycle enable --json`,
  lifecycleStatus: `${ONE_OFF_COMMAND} lifecycle status --json`,
};

const RECOMMENDED_FLOW = [
  {
    id: 'proof',
    purpose: 'Copy-only proof. Shows local before/after savings without touching originals.',
    command: COMMANDS.check,
  },
  {
    id: 'dry-run-pack',
    purpose: 'Plan cold-session packing across discovered providers without removing originals.',
    command: COMMANDS.dryRunPack,
  },
  {
    id: 'apply-pack',
    purpose: 'Archive and remove only after byte-exact restore verification and manifest writes.',
    command: COMMANDS.applyPack,
  },
  {
    id: 'restore',
    purpose: 'Restore archived sessions back to original provider paths when needed.',
    command: COMMANDS.applyUnpack,
  },
  {
    id: 'lifecycle',
    purpose:
      'Enable continuous lifecycle: provider wrappers auto-restore packed sessions; maintain re-packs cold ones.',
    command: COMMANDS.lifecycleEnable,
  },
  {
    id: 'open',
    purpose:
      'Look up a session and auto-uncompress it if packed (safe conflict skip if live differs).',
    command: COMMANDS.openSession,
  },
  {
    id: 'maintain',
    purpose: 'Re-pack cold sessions so storage stays low after restores.',
    command: COMMANDS.maintain,
  },
];

export const COMMANDS_THAT_CHANGE_FILES_WITHOUT_APPLY = [
  { command: 'restore', change: 'puts a packed session back.' },
  { command: 'open', change: 'puts a packed session back, even when lifecycle is off.' },
  { command: 'ensure-restored', change: 'puts a packed session back when lifecycle is on.' },
  {
    command: 'preflight',
    change: 'puts back the packed sessions named after -- when lifecycle is on.',
  },
  {
    command: 'watch',
    change:
      'puts a packed session back when an agent opens it. With lifecycle on, it also packs cold sessions and removes the originals when the program it started exits.',
  },
  { command: 'lifecycle enable', change: 'saves settings and installs the agent wrappers.' },
  { command: 'lifecycle disable', change: 'saves settings and removes the agent wrappers.' },
  { command: 'init', change: 'asks questions and saves settings, in a terminal without --json.' },
];

const providerIds = allProviders.map(function getProviderId(provider) {
  return provider.id;
});

export const agentGuide = {
  name: 'agent-session-pack',
  mode: 'agent-guide',
  summary: 'Agent-safe command map for local AI coding-agent session cold storage.',
  safety: {
    bareCommand: 'human-tty-only',
    defaultMutation: 'restore-and-lifecycle-commands',
    changesFilesWithoutApply: COMMANDS_THAT_CHANGE_FILES_WITHOUT_APPLY,
    machineOutput: '--json',
    applyConfirmation: '--apply --yes',
  },
  recommendedFlow: RECOMMENDED_FLOW,
  commands: COMMANDS,
  providers: providerIds,
  notes: [
    'Prefer explicit subcommands with --json.',
    'Bare agent-session-pack is for human TTY setup.',
    'Use --dry-run before any --apply command.',
    'The commands in safety.changesFilesWithoutApply have no preview and refuse --dry-run.',
    '--dry-run together with --apply is refused, and nothing changes.',
    'Use --max --dry-run to preview every archive-mode session without touching files.',
    'Use --older-than 1d to skip recent sessions from roughly the last 24 hours.',
    'lifecycle enable installs provider wrappers + PATH hint; open/preflight auto-restore packed sessions.',
    'Run maintain periodically (or after heavy restore) to re-pack cold sessions and keep savings.',
  ],
};

interface GuideFlags {
  readonly json?: boolean;
}

export async function runGuideCommand(flags: GuideFlags): Promise<CommandExit> {
  if (flags.json == true) {
    writeJsonReport(agentGuide);
  } else {
    process.stdout.write(`${createHumanAgentGuide()}\n`);
  }

  return { exitCode: EXIT_CODES.success };
}

export function createHumanAgentGuide(): string {
  const flowLines: string[] = [];

  for (const [index, step] of RECOMMENDED_FLOW.entries()) {
    flowLines.push(`${index + 1}. ${step.purpose}`, `   ${step.command}`);
  }

  const changeLines = COMMANDS_THAT_CHANGE_FILES_WITHOUT_APPLY.map(function toChangeLine(warning) {
    return `- ${warning.command}: ${warning.change}`;
  });

  return [
    'Agent-first quickstart',
    '',
    'Rules',
    '- Prefer explicit subcommands with --json.',
    '- Bare agent-session-pack is for human TTY setup.',
    '- pack, unpack and maintain change nothing until --apply is present.',
    '- Use --dry-run before --apply, then use --yes only for non-interactive execution.',
    '',
    'These change files right away, without --apply',
    ...changeLines,
    '',
    'Safe flow',
    ...flowLines,
    '',
    'Curiosity preview',
    COMMANDS.maxPreview,
    '',
    'Continuous storage lifecycle (opt-in)',
    COMMANDS.lifecycleEnable,
    '# put wrappers first: export PATH="$HOME/.agent-session-pack/bin:$PATH"',
    COMMANDS.openSession,
    COMMANDS.maintain,
    '',
    'Provider ids',
    providerIds.join(', '),
    '',
    'More help',
    'agent-session-pack <command> --help',
    'agent-session-pack guide --json',
  ].join('\n');
}
