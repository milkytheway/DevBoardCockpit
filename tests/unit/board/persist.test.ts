import { describe, it, expect } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { persistProfile, removeLeftoverFakeProfiles } from '../../../src/main/board/persist';
import { FAKE_PROFILE_ID } from '../../../src/main/hal/fake/profile';
import type { ConnectionProfile } from '../../../src/main/profiles/schema';

/**
 * Writing profiles into the user directory ✓.
 *
 * | Criterion | Why |
 * |---|---|
 * | the fake board's id is refused | its profile is made up in memory and **never written to disk** (AGENTS.md §8) — a persisted fake profile survives `COCKPIT_FAKE=off` and then poses as a board (found on 2026-12-05) |
 * | a leftover fake profile is removed at start-up | the same finding: the file must not outlive the run that wrote it |
 */

const REAL: ConnectionProfile = {
  id: 'board-ssh',
  label: 'Board · SSH',
  transport: 'ssh',
  board_pack: 'rk3588-atk',
  device_key: 'atk-01',
  options: { host: '192.168.100.10', port: 22 },
};

const FAKE: ConnectionProfile = {
  id: FAKE_PROFILE_ID,
  label: 'fake board · synthetic data',
  transport: 'ssh',
  board_pack: 'rk3588-atk',
  device_key: FAKE_PROFILE_ID,
  options: { pty: false, prompt: 'fake@rk3588' },
};

describe('persistProfile · the fake board is refused', () => {
  it('**the fake board\'s id is never written** ✓ (it says why instead of throwing ✓)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cockpit-user-profiles-'));
    const result = persistProfile(FAKE, dir, { overwrite: true });
    expect(result.written).toBe(false);
    expect(result.reason).toMatch(/fake/i);
    // → **Nothing landed** ✓ (the refusal happens before any write ✓).
    expect(existsSync(result.path)).toBe(false);
  });

  it('**the refusal comes even with overwrite** ✓ (a real profile is still written ✓)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cockpit-user-profiles-'));
    // The same call the settings save makes ✓ — the overwrite flag does not
    // lift the refusal ✓.
    expect(persistProfile(FAKE, dir, { overwrite: true }).written).toBe(false);
    const real = persistProfile(REAL, dir, { overwrite: true });
    expect(real.written).toBe(true);
    expect(existsSync(real.path)).toBe(true);
  });
});

describe('removeLeftoverFakeProfiles · the one-time clean-up', () => {
  it('**a fake profile that reached the disk is removed** ✓ (and the removal is logged ✓)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cockpit-user-profiles-'));
    mkdirSync(dir, { recursive: true });
    const path = join(dir, `${FAKE_PROFILE_ID}.json`);
    writeFileSync(path, '{}\n', 'utf8');
    const lines: string[] = [];
    const removed = removeLeftoverFakeProfiles(dir, (message) => lines.push(message));
    expect(removed).toEqual([FAKE_PROFILE_ID]);
    expect(existsSync(path)).toBe(false);
    expect(lines.join('\n')).toMatch(/fake/);
  });

  it('**a real profile is left alone** ✓ (only the fake ids are removed ✓)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cockpit-user-profiles-'));
    mkdirSync(dir, { recursive: true });
    const realPath = join(dir, 'board-ssh.json');
    writeFileSync(realPath, '{}\n', 'utf8');
    const removed = removeLeftoverFakeProfiles(dir);
    expect(removed).toEqual([]);
    expect(existsSync(realPath)).toBe(true);
  });

  it('**nothing to remove is a no-op** ✓ (no file, no log line ✓)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cockpit-user-profiles-'));
    const lines: string[] = [];
    const removed = removeLeftoverFakeProfiles(dir, (message) => lines.push(message));
    expect(removed).toEqual([]);
    expect(lines).toEqual([]);
  });
});
