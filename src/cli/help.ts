import { allProviders } from '../providers/all.js';
import { COMMAND_NAMES, type CommandName } from './invocation.js';
import { readPackageVersion } from './package-version.js';

const providerIds = allProviders.map(function getProviderId(provider) {
  return provider.id;
});

const providerIdList = new Intl.ListFormat('en', { type: 'disjunction' }).format(providerIds);

const JSON_FLAG_LINE = '--json              Write stable JSON output.';
const PROVIDER_FLAG_LINE = `--provider <id>      Provider id: ${providerIdList}.`;
const APPLY_FLAG_LINE = '--apply              Apply after verification.';
const YES_FLAG_LINE = '--yes                Confirm apply without a prompt.';
const SESSION_LINE = '<session>            Session id, slug, title, or provider-prefixed selector.';

interface CommandHelp {
  readonly description: string;
  readonly flags: ReadonlyArray<string>;
}

const COMMAND_HELP: Readonly<Record<CommandName, CommandHelp>> = {
  scan: {
    description: 'Scan provider stores and estimate sessions.',
    flags: [PROVIDER_FLAG_LINE, JSON_FLAG_LINE],
  },
  pack: {
    description: 'Pack cold sessions after verified archive restore.',
    flags: [
      PROVIDER_FLAG_LINE,
      '--older-than <age>  Cold threshold such as 7d, 2w, 30d, or 12h.',
      '--dry-run            Preview changes without removing originals.',
      '--all-providers      Discover every supported provider store on this machine.',
      '--max                Preview every archive-mode session candidate. Dry-run only.',
      APPLY_FLAG_LINE,
      YES_FLAG_LINE,
      JSON_FLAG_LINE,
    ],
  },
  restore: {
    description:
      'Restore a packed session by id, id prefix, name, slug, fuzzy words, or provider-prefixed selector.',
    flags: [
      '<selector>           Session id, name, slug, or provider-prefixed selector.',
      PROVIDER_FLAG_LINE,
      '--to <destination>   Restore destination: original (default).',
      JSON_FLAG_LINE,
    ],
  },
  guide: {
    description: 'Show safe commands for agents and automation.',
    flags: [JSON_FLAG_LINE],
  },
  list: {
    description: 'List sessions in the vault with date, size, status, name, and path.',
    flags: [PROVIDER_FLAG_LINE, JSON_FLAG_LINE],
  },
  unpack: {
    description: 'Restore archived sessions from the vault.',
    flags: [
      PROVIDER_FLAG_LINE,
      '--all-providers      Restore archived sessions for every supported provider.',
      APPLY_FLAG_LINE,
      YES_FLAG_LINE,
      JSON_FLAG_LINE,
    ],
  },
  open: {
    description: 'Look up a session and restore it if packed, even when lifecycle is off.',
    flags: [PROVIDER_FLAG_LINE, SESSION_LINE, JSON_FLAG_LINE],
  },
  lifecycle: {
    description:
      'Enable, disable, or show continuous restore-on-open + cold-pack lifecycle (installs provider wrappers).',
    flags: ['<action>             enable, disable, or status.', JSON_FLAG_LINE],
  },
  doctor: {
    description: 'Check local prerequisites.',
    flags: [JSON_FLAG_LINE],
  },
  savings: {
    description: 'Show copy-only local before/after compression proof.',
    flags: [PROVIDER_FLAG_LINE, JSON_FLAG_LINE],
  },
  check: {
    description: 'Run the no-install local savings proof.',
    flags: [PROVIDER_FLAG_LINE, JSON_FLAG_LINE],
  },
  init: {
    description: 'Show the vault policy. In a terminal, ask questions and save it.',
    flags: ['--apply              Save the default config without questions.', JSON_FLAG_LINE],
  },
  maintain: {
    description:
      'Pack cold live sessions again (continuous storage). Uses setup coldAfter when lifecycle is enabled.',
    flags: [
      PROVIDER_FLAG_LINE,
      APPLY_FLAG_LINE,
      YES_FLAG_LINE,
      '--dry-run            Preview cold candidates without packing.',
      JSON_FLAG_LINE,
    ],
  },
  preflight: {
    description:
      'Auto-restore packed sessions found in provider argv when lifecycle is enabled (wrapper hook).',
    flags: [PROVIDER_FLAG_LINE, JSON_FLAG_LINE],
  },
  watch: {
    description:
      'Watch archived session stubs and auto-restore when a provider opens them (GUI-friendly).',
    flags: [
      PROVIDER_FLAG_LINE,
      JSON_FLAG_LINE,
      '--poll-ms <ms>       Poll interval in milliseconds (default 750).',
    ],
  },
  'ensure-restored': {
    description:
      'Restore one archived session before provider resume when restore-on-launch is enabled.',
    flags: [PROVIDER_FLAG_LINE, SESSION_LINE, JSON_FLAG_LINE],
  },
};

export function createCommandUsage(commandName: CommandName | null): string {
  const header = [
    `agent-session-pack ${readPackageVersion()}`,
    'Pack cold local AI coding-agent sessions with byte-exact restore.',
    '',
  ];

  if (commandName == null) {
    const commandLines = COMMAND_NAMES.map(createCommandLine);
    return [...header, 'Commands:', ...commandLines, ''].join('\n');
  }

  const flagLines = COMMAND_HELP[commandName].flags.map(function indentFlag(flagLine) {
    return `  ${flagLine}`;
  });

  return [...header, createCommandLine(commandName), '', 'Flags:', ...flagLines, ''].join('\n');
}

function createCommandLine(commandName: CommandName): string {
  return `  ${commandName.padEnd(16)} ${COMMAND_HELP[commandName].description}`;
}
