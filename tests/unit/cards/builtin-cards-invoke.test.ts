import { describe, it, expect } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseManifest } from '../../../src/main/cards/manifest';
import { missingTags } from '../../../src/main/cards/state';
import { loadBoardPack } from '../../../src/main/tags/pack';
import { packView } from '../../../src/main/tags/pack-view';

/**
 * Every built-in card script honours its own manifest.
 *
 * Why it has to be checked:
 *
 * Contract `spec/03` §2 and §9 rule 7: an action a card triggers has to be in
 * its `permissions.write` — "the declaration is the permission". The host
 * refuses everything else at runtime, so a card that invokes an id its
 * manifest does not list has a control that **can never work** (finding N30's
 * neighbour: `board-actions` invoked `cpu.governor.set_all` while its
 * manifest listed `cpu.governor.set`).
 *
 * Why it is checked over **every directory under `cards/`**: the same gap in
 * any future built-in card would be found by this one test, not by a board in
 * front of a dead switch.
 */
const REPO_ROOT = resolve(__dirname, '../../..');
const CARDS_ROOT = join(REPO_ROOT, 'cards');

describe('the built-in cards invoke only what their manifests allow', () => {
  it('every `invoke(<id>` literal of a card script is in `permissions.write` (contract §9 rule 7)', () => {
    const offenders: string[] = [];
    for (const entry of readdirSync(CARDS_ROOT, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const cardDir = join(CARDS_ROOT, entry.name);
      const manifestPath = join(cardDir, 'manifest.json');
      const scriptPath = join(cardDir, 'card.js');
      if (!existsSync(manifestPath) || !existsSync(scriptPath)) continue;

      const raw = JSON.parse(readFileSync(manifestPath, 'utf8')) as unknown;
      const manifest = parseManifest(raw, `cards/${entry.name}`);
      const write = new Set(manifest.permissions.write);

      const script = readFileSync(scriptPath, 'utf8');
      for (const match of script.matchAll(/invoke\((['"])([^'"]+)\1/g)) {
        const id = match[2];
        if (!write.has(id)) offenders.push(`cards/${entry.name}/card.js invokes "${id}"`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

/**
 * Every built-in card is **not degraded on the shipped pack**.
 *
 * Why it has to be checked:
 *
 * `missingTags` (`src/main/cards/state.ts`) treats **every** pattern in
 * `permissions.read` as something the board must provide — the contract has
 * no way to declare a tag "optional". A card that adds a reading only some
 * packs have (the generic recipe binds `custom.<pack>.led.brightness`, the
 * shipped `rk3588-atk` pack provides no LED tag) is therefore reported
 * degraded on the board people actually have: it would show up in
 * `list_cards` for every agent.
 *
 * → A built-in card may only read what the shipped pack provides ✓ — if a
 *   tag is not on the board, the card waits instead of asking for it.
 */
describe('the built-in cards are not degraded on the shipped pack', () => {
  it('every `permissions.read` pattern of a built-in card is provided by `profiles/boards/rk3588-atk`', () => {
    const pack = packView(loadBoardPack(join(REPO_ROOT, 'profiles', 'boards', 'rk3588-atk')));
    const offenders: string[] = [];
    for (const entry of readdirSync(CARDS_ROOT, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const manifestPath = join(CARDS_ROOT, entry.name, 'manifest.json');
      if (!existsSync(manifestPath)) continue;
      const raw = JSON.parse(readFileSync(manifestPath, 'utf8')) as unknown;
      const manifest = parseManifest(raw, `cards/${entry.name}`);
      for (const tag of missingTags(manifest, pack)) {
        offenders.push(`cards/${entry.name} is missing "${tag}" on the shipped pack`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
