/**
 * **Writing the resolved profile into the user's own directory.**
 *
 * ── Why the user directory ──
 *
 * → The built-in profiles live **inside the application archive** ✓ → they
 *   are read-only ✓ → the machine-specific values cannot be written there ✓.
 * → The user directory is writable ✓ → and on the same id **the user's copy
 *   wins** ✓ (`profiles/loader.ts` ✓) → so writing there is what "the
 *   connection is set up on this machine" means ✓.
 *
 * ── The rule about overwriting ──
 *
 * → **An existing file in the user directory is never overwritten** ✓ —
 *   it is the person's own configuration ✓ (the kit's rule is the same ✓:
 *   installing fills in what is missing ✓).
 * → The built-in copy keeps its placeholder ✓ → so the user can always see
 *   what the shipped value was ✓.
 */
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fakeProfileIds, isFakeProfileId } from '../hal/fake/profile';
import type { ConnectionProfile } from '../profiles/schema';

export interface PersistResult {
  /** Was a file written? */
  written: boolean;
  /** Where it went (or would go) */
  path: string;
  /** Why it was not written (when it was not ✓) */
  reason?: string;
}

/**
 * Write the profile into the user directory ✓.
 *
 * → **Never overwrites** ✓ (an existing file there is the person's own ✓)
 *   — **unless the person says so** ✓ (`overwrite` ✓ · the board setup is
 *   exactly that ✓).
 * → Written through a temporary file ✓ (a half-written file would be read
 *   back as "no profile" ✓ — the same rule the permission store follows ✓).
 */
export function persistProfile(
  profile: ConnectionProfile,
  userProfilesDir: string,
  opts: { overwrite?: boolean } = {},
): PersistResult {
  const path = join(userProfilesDir, `${profile.id}.json`);
  // → **The fake board's profile is never written** ✓ (AGENTS.md §8 ✓): it is
  //   made up in memory ✓, and a file on disk would outlive the run ✓ — with
  //   `COCKPIT_FAKE=off` the loader still reads it ✓ and the synthetic board
  //   poses as a real one ✗ (found on 2026-12-05 ✓). It refuses — it does not
  //   throw ✓ — so a caller that loops over profiles keeps going ✓.
  if (isFakeProfileId(profile.id)) {
    return { written: false, path, reason: 'the fake board\'s profile is never written to disk (it is synthetic data)' };
  }
  if (existsSync(path) && opts.overwrite !== true) {
    return { written: false, path, reason: 'the user directory already has a profile with this id' };
  }
  mkdirSync(userProfilesDir, { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(profile, null, 2)}\n`, 'utf8');
  renameSync(tmp, path);
  return { written: true, path };
}

/**
 * **The fake profile must never be on disk** ✓ — and one run once put it
 * there ✗ (the settings save of 2026-12-05 ✓). This removes such a leftover
 * at start-up ✓, so a machine that was hit does not carry the synthetic
 * board forever ✓.
 *
 * → It runs **whatever the fake mode is** ✓ (`COCKPIT_FAKE=off` is exactly
 *   the case where the file does the most harm ✓).
 * → It logs **one line** ✓ — but only when it removed something ✓ (a clean
 *   machine must not be announced ✓).
 *
 * @returns The ids whose file was removed.
 */
export function removeLeftoverFakeProfiles(
  userProfilesDir: string,
  log: (message: string) => void = (message) => console.log(message),
): string[] {
  const removed: string[] = [];
  for (const id of fakeProfileIds()) {
    const path = join(userProfilesDir, `${id}.json`);
    if (!existsSync(path)) continue;
    rmSync(path, { force: true });
    removed.push(id);
  }
  if (removed.length > 0) {
    log(`[board] removed the fake board's profile(s) that must never have been written: ${removed.join(', ')}`);
  }
  return removed;
}
