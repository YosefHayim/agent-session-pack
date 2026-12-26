import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { type CommandExit, EXIT_CODES } from '../shared/exit-codes.js';

const execFileAsync = promisify(execFile);

interface ToolCheck {
  readonly available: boolean;
  readonly version?: string;
}

interface DoctorFlags {
  readonly json?: boolean | undefined;
}

export async function runDoctorCommand(flags: DoctorFlags): Promise<CommandExit> {
  const zstd = await checkTool('zstd');
  const sqlite3 = await checkTool('sqlite3');

  if (flags.json == true) {
    process.stdout.write(`${JSON.stringify({ sqlite3, zstd })}\n`);
    return { exitCode: EXIT_CODES.success };
  }

  process.stdout.write(`zstd: ${describeToolCheck(zstd)}\n`);
  process.stdout.write(`sqlite3: ${describeToolCheck(sqlite3)}\n`);
  return { exitCode: EXIT_CODES.success };
}

async function checkTool(toolName: string): Promise<ToolCheck> {
  try {
    // A tool that hangs on --version must not hang the doctor.
    const printout = await execFileAsync(toolName, ['--version'], { timeout: 10_000 });

    return { available: true, version: printout.stdout.trim() };
  } catch {
    return { available: false };
  }
}

function describeToolCheck(toolCheck: ToolCheck): string {
  return toolCheck.version ?? 'missing';
}
