import { askTerminalLine, isYes } from './terminal.js';

interface ApplyConfirmationRequest {
  readonly action: string;
  readonly apply: boolean | undefined;
  readonly json: boolean | undefined;
  readonly yes: boolean | undefined;
}

// Returns undefined when there is nothing to confirm, because --apply is missing.
export async function askApplyConfirmation(
  request: ApplyConfirmationRequest,
): Promise<boolean | undefined> {
  if (request.apply != true) {
    return undefined;
  }

  if (request.yes == true) {
    return true;
  }

  const canAsk = process.stdin.isTTY == true && process.stdout.isTTY == true;

  if (request.json == true || canAsk == false) {
    return false;
  }

  const answer = await askTerminalLine(`${request.action}. Continue? [y/N] `);

  return answer != null && isYes(answer);
}
