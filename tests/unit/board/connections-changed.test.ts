import { describe, it, expect } from 'vitest';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyBoardValuesToProfiles } from '../../../src/main/board/apply';
import { prepareProfile } from '../../../src/main/board/prepare';
import { persistProfile } from '../../../src/main/board/persist';
import { FAKE_PROFILE_ID } from '../../../src/main/hal/fake/profile';
import type { ConnectionProfile } from '../../../src/main/profiles/schema';
import type { SpawnResult } from '../../../src/main/util/spawn';

/**
 * **The set of connections changed → the interface hears about it.**
 *
 * The board picker used to say "not connected" while the application was already
 * sampling (finding N1, 2026-12-05): the list was fetched once at boot and
 * nothing told the renderer when a mutation point wrote a profile or moved
 * the current one. The rule now is: **every mutation point notifies**.
 *
 * What can be isolated as pure functions is tested here:
 *
 * | Mutation point | The decision under test |
 * |---|---|
 * | the settings save (`boardApply`) | fires the change when a profile was written ✓ · **skips the fake profile** (AGENTS.md §8 ✓ — found on 2026-12-05 ✓) |
 * | the automatic repair (`prepareProfile`) | fires `onPersisted` when the repair was written ✓ · stays silent when nothing changed ✓ |
 */

const ADB: ConnectionProfile = {
  id: 'board-adb',
  label: 'Board · ADB',
  transport: 'adb',
  board_pack: 'rk3588-atk',
  device_key: 'ATK-DLRK3588',
  options: { serial: '0000000000000000' },
};

const SSH: ConnectionProfile = {
  id: 'board-ssh',
  label: 'Board · SSH',
  transport: 'ssh',
  board_pack: 'rk3588-atk',
  device_key: 'ATK-DLRK3588',
  options: { host: '192.0.2.100', port: 22 },
};

/** The fake board as `listProfiles()` splices it in (it carries the board pack too). */
const FAKE: ConnectionProfile = {
  id: FAKE_PROFILE_ID,
  label: 'fake board · synthetic data',
  transport: 'ssh',
  board_pack: 'rk3588-atk',
  device_key: FAKE_PROFILE_ID,
  options: { pty: false, prompt: 'fake@rk3588' },
};

const VALUES = {
  boardPack: 'rk3588-atk',
  adbSerial: 'a1b2c3d4e5f60718',
  address: '192.168.100.10',
  serialPort: 'COM7',
  keyFilename: '',
};

describe('the settings save · applyBoardValuesToProfiles', () => {
  it('**the real profiles are written and the change fires once** ✓', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cockpit-user-profiles-'));
    let changes = 0;
    const result = applyBoardValuesToProfiles([ADB, SSH], VALUES, {
      persist: (profile) => persistProfile(profile, dir, { overwrite: true }),
      onChange: () => {
        changes += 1;
      },
    });
    // The result counts the written profiles ✓ (the wording of the save ✓).
    expect(result.written).toEqual(['board-adb', 'board-ssh']);
    expect(result.kept).toEqual([]);
    // → **One change, one event** ✓ (two writes are one mutation of the list ✓).
    expect(changes).toBe(1);
  });

  it('**the fake profile is skipped before anything is written** ✓ (it is in neither list ✓)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cockpit-user-profiles-'));
    const persisted: string[] = [];
    let changes = 0;
    const result = applyBoardValuesToProfiles([ADB, FAKE, SSH], VALUES, {
      persist: (profile) => {
        persisted.push(profile.id);
        return persistProfile(profile, dir, { overwrite: true });
      },
      onChange: () => {
        changes += 1;
      },
    });
    // → The fake profile never reaches the persist call ✓ (the belt before
    //   the braces of `persistProfile` ✓) and the save's result does not
    //   count it ✓ (the feedback counted it as written once ✗ — found on
    //   2026-12-05 ✓).
    expect(persisted).toEqual(['board-adb', 'board-ssh']);
    expect(result.written).not.toContain(FAKE_PROFILE_ID);
    expect(result.kept).not.toContain(FAKE_PROFILE_ID);
    expect(changes).toBe(1);
    expect(existsSync(join(dir, `${FAKE_PROFILE_ID}.json`))).toBe(false);
  });

  it('**nothing written, no change event** ✓ (a no-op save must not make the interface re-fetch ✓)', () => {
    let changes = 0;
    const result = applyBoardValuesToProfiles([ADB], VALUES, {
      persist: () => ({ written: false, path: '', reason: 'not written' }),
      onChange: () => {
        changes += 1;
      },
    });
    expect(result.written).toEqual([]);
    expect(result.kept).toEqual(['board-adb']);
    expect(changes).toBe(0);
  });

  it('**a profile of another board pack is not touched** ✓ (the values belong to one board ✓)', () => {
    const guest: ConnectionProfile = {
      id: 'ubuntu-ssh',
      label: 'Guest',
      transport: 'ssh',
      options: { host: '198.51.100.10', port: 22 },
    };
    const dir = mkdtempSync(join(tmpdir(), 'cockpit-user-profiles-'));
    const result = applyBoardValuesToProfiles([guest], VALUES, {
      persist: (profile) => persistProfile(profile, dir, { overwrite: true }),
    });
    expect(result.written).toEqual([]);
    expect(result.kept).toEqual([]);
  });
});

describe('the automatic repair · the change notification', () => {
  /** The same runner the prepare tests use: one adb device, the address it reports. */
  function runnerOf(answers: { devices: string; address: string; model: string }) {
    return async (_command: string, args: string[]): Promise<SpawnResult> => {
      const key = args.join(' ');
      if (key.includes('devices')) return { exitCode: 0, stdout: answers.devices, stderr: '', durationMs: 1, timedOut: false };
      if (key.includes('ip -4 addr show')) return { exitCode: 0, stdout: answers.address, stderr: '', durationMs: 1, timedOut: false };
      if (key.includes('device-tree/model')) return { exitCode: 0, stdout: answers.model, stderr: '', durationMs: 1, timedOut: false };
      return { exitCode: 0, stdout: '', stderr: '', durationMs: 1, timedOut: false };
    };
  }

  const PLACEHOLDER: ConnectionProfile = {
    id: 'board-ssh',
    label: 'Board · SSH',
    transport: 'ssh',
    board_pack: 'rk3588-atk',
    device_key: 'atk-01',
    options: { host: '192.0.2.100', port: 22, username: 'root' },
  };

  it('**a repair that is written fires onPersisted** ✓ (the auto-repair is a mutation point ✓)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cockpit-user-profiles-'));
    const persisted: string[] = [];
    const prepared = await prepareProfile(PLACEHOLDER, {
      runner: runnerOf({
        devices: 'a1b2c3d4e5f60718\tdevice',
        address: '    inet 192.168.100.10/24 scope global eth0',
        model: 'ATK-DLRK3588 Board',
      }),
      expectedModels: ['ATK-DLRK3588'],
      userProfilesDir: dir,
      onPersisted: (profileId) => persisted.push(profileId),
    });
    expect(prepared.options['host']).toBe('192.168.100.10');
    expect(existsSync(join(dir, 'board-ssh.json'))).toBe(true);
    expect(persisted).toEqual(['board-ssh']);
  });

  it('**a profile with real values stays silent** ✓ (nothing written, nothing notified ✓)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cockpit-user-profiles-'));
    const persisted: string[] = [];
    const profile: ConnectionProfile = {
      ...PLACEHOLDER,
      options: { host: '192.168.100.10', port: 22, username: 'root', key_filename: 'C:\\keys\\board' },
    };
    await prepareProfile(profile, {
      runner: runnerOf({ devices: '', address: '', model: '' }),
      userProfilesDir: dir,
      onPersisted: (profileId) => persisted.push(profileId),
    });
    expect(persisted).toEqual([]);
    expect(existsSync(join(dir, 'board-ssh.json'))).toBe(false);
  });
});
