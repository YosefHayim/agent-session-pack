import { randomUUID } from 'node:crypto';
import { chmod, link, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  ensureDirectory,
  PRIVATE_DIRECTORY_MODE,
  PRIVATE_FILE_MODE,
  readFileSystemErrorCode,
} from '../shared/file-system.js';

const heldVaultLocks = new Set<string>();

// Only one run may change the vault at a time. Two runs packing or restoring the same session
// could each remove what the other just wrote. A nested call from the same run reuses the lock.
export async function withVaultLock<LockedWork>(
  vaultPath: string,
  work: () => Promise<LockedWork>,
): Promise<LockedWork> {
  const lockPath = join(resolve(vaultPath), 'vault.lock');

  if (heldVaultLocks.has(lockPath)) {
    return work();
  }

  const lockToken = await lockVault(vaultPath, lockPath);
  heldVaultLocks.add(lockPath);

  try {
    return await work();
  } finally {
    heldVaultLocks.delete(lockPath);
    await releaseVaultLock(lockPath, lockToken);
  }
}

// Returns the token written into the lock, so the run removes only a lock it still owns.
async function lockVault(vaultPath: string, lockPath: string): Promise<string> {
  await ensureDirectory(vaultPath);
  await chmod(vaultPath, PRIVATE_DIRECTORY_MODE);

  const lockToken = `${process.pid} ${randomUUID()}\n`;

  if (await createLockFile(lockPath, lockToken)) {
    return lockToken;
  }

  await assertLockHolderEnded(lockPath);

  // Two runs may both find the same ended holder. Only the run that creates the takeover file
  // may remove the old lock, so one run can never remove a lock another run just took.
  const takeoverPath = `${lockPath}.takeover`;
  const isTakeoverCreated = await createLockFile(takeoverPath, lockToken);

  if (!isTakeoverCreated) {
    throw new Error(
      `Another agent-session-pack run is taking over the vault lock. Try again, or delete ${takeoverPath} if no run is active.`,
    );
  }

  try {
    await assertLockHolderEnded(lockPath);
    await rm(lockPath, { force: true });
    const isLockCreatedAfterCleanup = await createLockFile(lockPath, lockToken);

    if (!isLockCreatedAfterCleanup) {
      throw new Error(`Another agent-session-pack run took the vault lock ${lockPath}. Try again.`);
    }
  } finally {
    await rm(takeoverPath, { force: true });
  }

  return lockToken;
}

async function assertLockHolderEnded(lockPath: string): Promise<void> {
  const holderPid = await readLockHolderPid(lockPath);

  if (isProcessRunning(holderPid)) {
    throw new Error(
      `Another agent-session-pack run is changing the vault (pid ${holderPid}). Wait for it to finish, or delete ${lockPath} if no run is active.`,
    );
  }
}

async function releaseVaultLock(lockPath: string, lockToken: string): Promise<void> {
  let currentLockToken: string;

  try {
    currentLockToken = await readFile(lockPath, 'utf8');
  } catch {
    return;
  }

  if (currentLockToken == lockToken) {
    await rm(lockPath, { force: true });
  }
}

// The token is written to a staging file first and then linked into place, so another run never
// reads a lock that exists but is still empty and mistakes it for a stale one.
async function createLockFile(lockPath: string, lockToken: string): Promise<boolean> {
  const stagingPath = `${lockPath}.${randomUUID()}`;

  try {
    await writeFile(stagingPath, lockToken, { flag: 'wx', mode: PRIVATE_FILE_MODE });
    await link(stagingPath, lockPath);
    return true;
  } catch (error) {
    if (readFileSystemErrorCode(error) == 'EEXIST') {
      return false;
    }

    throw new Error(`Could not create vault lock ${lockPath}`, { cause: error });
  } finally {
    await rm(stagingPath, { force: true });
  }
}

async function readLockHolderPid(lockPath: string): Promise<number | null> {
  try {
    const lockText = await readFile(lockPath, 'utf8');
    const holderPid = Number.parseInt(lockText, 10);

    if (Number.isInteger(holderPid) && holderPid > 0) {
      return holderPid;
    }

    return null;
  } catch {
    return null;
  }
}

function isProcessRunning(pid: number | null): boolean {
  if (pid == null) {
    return false;
  }

  try {
    // Signal 0 sends nothing; it only checks that the process exists.
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists but belongs to another user.
    return readFileSystemErrorCode(error) == 'EPERM';
  }
}
