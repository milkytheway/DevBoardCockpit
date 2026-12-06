import { CardRegistry } from './registry';
import type { CardRoot } from './roots';
import { CardSessionManager, type RuntimeReader } from './session';
import type { CardServices } from './api-registry';
import { CardStorage } from './storage';
import { CardRuntimeLog } from './runtime-log';
import { createCardProtocol } from './protocol';
import { bridgeScriptFor } from './bridge-script';
import { cspScriptFor } from './csp-script';
import { LayoutStore } from './layout';
import { cardApis } from './api-registry';
import { parseManifest } from './manifest';
import { validateCard } from './validate';
import { aliasVars, themeCss } from '../../shared/theme/map';
import { baseStyleBlock } from '../../shared/theme/base-css';
import type { CardPermissions } from './permissions';
import type { CardInstanceInfo, CardRequest, CardResponse } from '../../shared/ipc-contract';
import type { ErrorReporter } from '../../shared/errors';
import { normalizeLayout } from '../../shared/layout';
import type { LayoutState } from '../../shared/layout';
import { DEFAULT_WORKBENCH, emptyLayout, seedLayout } from '../../shared/layout';
import { missingTags } from './state';
import type { PackView } from '../tags/pack-view';
import type { ThemeName } from '../../shared/theme/seed';
import { IPC } from '../../shared/ipc-contract';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { mimeFor } from './paths';

/**
 * The **wiring** of the card host: the registry, the session, the protocol, the
 * storage and the log are connected into one thing.
 *
 * ── Why it is a module of its own ──
 *
 * `main/index.ts` is the entry point of Electron (window, IPC, title bar),
 * **it must not grow into a wiring diagram of the cards**. Here "how a card
 * comes alive" is collected in one place, and the entry point only calls three
 * lines:
 *
 * ```ts
 * const cards = createCardWiring({ … });
 * protocol.handle('cockpit', cards.protocol);
 * handle(IPC.cardsList, () => cards.list());
 * ```
 */
export interface CardWiringDeps {
  /** The two roots of the card directories */
  roots: CardRoot[];
  /** The source of the readings */
  runtime: RuntimeReader;
  /** The push channel (main → page → card) */
  broadcast: (channel: string, ...args: unknown[]) => void;
  /** The current connection (in v1 there is only one) */
  currentConnectionId: () => string | null;
  /**
   * **The view of the current board pack** (`null` = no board connected —
   * nothing is judged then, never guessed).
   *
   * → It decides twice: which cards are **supported** (the seed candidates ✓
   *   · `list().unsupportedTags` ✓) and which read patterns a card learns
   *   about through `degradation()` ✓.
   */
  packView: () => PackView | null;
  /** The identity of the current connection (for `capabilities()`) */
  connectionInfo?: (connectionId: string | null) => { label: string; transport: string } | null;
  /** The permission set of this card (manifest + authorised) */
  permsFor: (cardId: string) => CardPermissions;
  /**
     * The workflow ids declared in the host (rule 14 ✓).
     *
     * → `null` = **offline** (it cannot be looked up ✓) → rule 14 is degraded
     *   into a **warning** ✓.
     */
  availableWorkflows?: () => string[] | null;
  /**
     * The **action ids** of the current board pack (rule 5 ✓).
     *
     * → `null` = **offline** (it cannot be looked up ✓) → rule 5 is degraded into
     *   a **warning** ✓
     * → **When it is not `null` the real table is given** ✓ — **the same reading
     *   as the MCP `validate_card`** ✓ (both routes have to give the same
     *   answer ✓ — otherwise "one product, two answers" ✗).
     */
  availableActions?: () => string[] | null;
  /**
     * The write side of each card (the action executor, M6).
     *
     * Made a **factory**: the executor has to hold the **authorisation of this
     * card**, and the authorisation is one per card.
     */
  actionsFor?: (cardId: string) => CardServices['actions'];
  /**
     * The **workflow side** of each card (plan 7 ✓).
     *
     * Made a **factory**: the authorisation of a workflow is one per card ✓ (the
     * same shape as `actionsFor` ✓).
     */
  workflowsFor?: (cardId: string) => CardServices['workflows'];
  bootLogFor?: (cardId: string) => CardServices['bootLog'];
  /** The root directory of the storage */
  storageDir: string;
  /** The layout file (**the book of the host**: which card sits in which cell) */
  layoutFile: string;
  /** The build output directory of the shell (`cockpit://app/` is served from here) */
  shellDir?: string;
  /** The CSP of the shell (for the production build; **in development Vite is used, not it**) */
  shellCsp?: string;
  /** The current skin */
  theme?: () => ThemeName;
  now?: () => number;
  /**
   * **The failures that do not come back as an IPC failure** ✓.
   *
   * → A host call of a card that threw is answered to the card as
   *   `{ok:false, reason}` ✓ → that is a **successful** invoke ✓ → the
   *   renderer never sees it ✗.
   * → This hook is the way out ✓ → the **main process wires it once** ✓
   *   (here it is only passed on ✓ → this module does not know that the
   *   renderer exists ✓).
   */
  onError?: ErrorReporter;
}

export interface CardWiring {
  registry: CardRegistry;
  sessions: CardSessionManager;
  storage: CardStorage;
  log: CardRuntimeLog;
  /** The handler of `cockpit://` */
  protocol: (request: Request) => Response;
  /** The installed cards (the page renders the card area from them) */
  list: () => CardInstanceInfo[];
  /** One request of a card */
  handleRequest: (req: CardRequest) => Promise<CardResponse>;
  /** Reads the layout */
  layoutGet: () => LayoutState;
  /** Stores the layout */
  layoutSet: (state: LayoutState) => void;
  /**
   * **The board changed** ✓ → the cells follow ✓.
   *
   * → Without it the cards of the main area **disappear** when the board is
   *   switched ✓ (the cells are bound to the old connection id ✓ — found on
   *   2026-11-21 ✓).
   */
  layoutRebind: (from: string | null, to: string | null) => void;
  /**
   * **The default workbench, seeded once** (decision D15 ✓).
   *
   * → The trigger is the **absence of the layout file** ✓ — never "units is
   *   empty" ✗ (a user who deliberately removed every card must not get them
   *   back ✓ — file absence happens once per data directory ✓).
   * → The candidates are the installed cards of `DEFAULT_WORKBENCH` whose
   *   read patterns the current board pack all provides ✓ (a card the board
   *   cannot feed is not placed ✗).
   * → `true` = the file was written (the caller announces it ✓ — the
   *   renderer re-reads cards, connections and layout on the event ✓);
   *   `false` = the file was already there, nothing was touched ✓.
   */
  layoutSeedIfAbsent: () => boolean;
  /**
   * **The default workbench again, on demand** (the reset of the current
   * connection's workbench ✓).
   *
   * → The cells bound to the current connection — and the `null`-bound cells
   *   of installed cards (they describe the current view ✓) — are replaced
   *   by a fresh seed ✓.
   * → The cells of other connections and of uninstalled cards are kept ✓
   *   (it is a reset of **this** board's workbench ✓, not of the book ✓).
   * → Writes and returns the state ✓.
   */
  layoutResetDefault: () => LayoutState;
  /** Discovers the cards again (hot plug) */
  refresh: () => void;
  /** Attributes a CSP violation to the runtime log of a card */
  captureCspViolation: (details: { message: string; sourceUrl: string }) => string | null;
  /** Stops the watching */
  stop: () => void;
}

export function createCardWiring(deps: CardWiringDeps): CardWiring {
  const theme = deps.theme ?? ((): ThemeName => 'dark');
  const now = deps.now ?? (() => Date.now());

  const registry = new CardRegistry({
    roots: deps.roots,
    loadManifest: (dir) => loadManifestOf(dir),
    validate: (manifest, dir) => {
      const result = validateManifest(manifest, dir, registry, deps.availableWorkflows, deps.availableActions);
      return [...result.errors, ...result.warnings];
    },
  });

  const storage = new CardStorage({ dir: deps.storageDir });
  const log = new CardRuntimeLog({ now });
  const layout = new LayoutStore({ file: deps.layoutFile, now });

  /**
   * **The connection the cards are on** ✓ (the last one that was seen ✓).
   *
   * → The cells of the work area are bound to `(cardId, connectionId)` ✓
   *   (contract `spec/03` §7 ✓) → the instances of the cards carry the
   *   **current** connection ✓ → when the connection changes ✓ the cells have
   *   to follow it ✓ (**otherwise the cards disappear from the main area** ✗
   *   — the cell carries the old connection ✓ and the instance the new one ✓
   *   → no key matches ✓).
   * → It happens **here** ✓ because this is the place where the current
   *   connection is read ✓ → **every** path that changes it comes through
   *   here ✓ (the board connects on its own at start ✓ · the runtime tries
   *   another channel ✓ · the person switches the board ✓).
   */
  let lastConnectionId: string | null = null;
  /**
   * **Has a board been connected in this process yet?** ✓
   *
   * → The first one takes the cells of the session before ✓ (`follow` ✓):
   * the session before ended on some connection ✓ and its cells stayed there
   * ✓ → a launch that samples another connection of the board ✓ found no
   * cell of its own ✗ → the work area of a returning person was empty ✗
   * (measured on the real board on 2026-12-06 ✓: the sampling had been moved
   * to the serial port ✓, the next launch sampled ADB ✓ → "no cards yet" ✗).
   */
  let firstConnectionTaken = false;
  /** card id → the current instance id (used to notice "the instance changed") */
  const instanceByCard = new Map<string, string>();

  const sessions = new CardSessionManager({
    runtime: deps.runtime,
    permsFor: deps.permsFor,
    now,
    push: (instanceId, payload) => {
      deps.broadcast(IPC.cardsEvent, instanceId, payload);
    },
    storageFor: (cardId) => ({
      get: (key) => storage.get(cardId, key),
      set: (key, value) => storage.set(cardId, key, value),
      remove: (key) => storage.remove(cardId, key),
      keys: () => storage.keys(cardId),
      clear: () => storage.clear(cardId),
    }),
    logFor: (cardId) => (level, message) => {
      log.append(cardId, { source: 'card', level, message });
    },
    ...(deps.actionsFor === undefined ? {} : { actionsFor: deps.actionsFor }),
    ...(deps.workflowsFor === undefined ? {} : { workflowsFor: deps.workflowsFor }),
    ...(deps.bootLogFor === undefined ? {} : { bootLogFor: deps.bootLogFor }),
    ...(deps.onError === undefined ? {} : { onError: deps.onError }),
    connectionInfo: deps.connectionInfo,
    // → **The unsupported read patterns of this card** ✓ (the pack does not
    //   provide them at all ✓) — derived from its own `permissions.read` ✓,
    //   so the permission filter of `degradation()` still holds ✓.
    unsupportedFor: (cardId) => {
      const card = registry.cards().find((c) => c.cardId === cardId);
      return card === undefined ? [] : missingTags(card.manifest, deps.packView());
    },
  });

  const cardProtocol = createCardProtocol({
    dirOfInstance: (instanceId) => registry.dirOfInstance(instanceId),
    entryOfInstance: (instanceId) => registry.entryOfInstance(instanceId) ?? 'index.html',
    bridgeScript: (instanceId) => bridgeScriptFor(cardApis(), instanceId),
    cspScript: (instanceId) => cspScriptFor(instanceId),
    themeStyle: () => `${themeCss(theme(), ':root')}\n${baseStyleBlock()}`,
  });

  /**
     * The handler of `cockpit://`: `app` is the shell, `card` is a card.
     *
     * **Why the shell goes through the protocol as well**: `'self'` on `file://`
     * **matches nothing at all** (the origin of a local scheme is opaque) — the
     * shell needs a real origin to have a CSP.
     * → The shell of the production build is served from `cockpit://app/` ✓
     */
  const protocol = (request: Request): Response => {
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return new Response('not found', { status: 404 });
    }
    if (url.hostname === 'app') return serveShell(url, deps.shellDir, deps.shellCsp);
    return cardProtocol(request);
  };

  return {
    registry,
    sessions,
    storage,
    log,
    protocol,
    list: () => {
      const cards = registry.cards();
      const connectionId = deps.currentConnectionId();
      // → **The connection changed** ✓ → the cells of the work area follow it ✓
      //   (without this the cards disappear from the main area ✗ — found on
      //   2026-11-22 ✓: the re-binding only happened when the person switched
      //   the board by hand ✗, and the board that connects **on its own** at
      //   start ✗ — the usual case ✓ — left the cells on the old connection ✗).
      if (connectionId !== lastConnectionId) {
        if (!firstConnectionTaken && connectionId !== null) {
          layout.follow(connectionId);
          firstConnectionTaken = true;
        } else {
          layout.rebind(lastConnectionId, connectionId);
        }
        lastConnectionId = connectionId;
      }
      const out: CardInstanceInfo[] = [];
      for (const card of cards) {
        const { instanceId, url } = registry.instanceFor(card.cardId, connectionId);
        const previous = instanceByCard.get(card.cardId);
        // **The instance changed (the connection changed) → the old session has to be closed**:
        // its subscriptions are still attached to the runtime; without closing it they can never be released (RF-4)
        if (previous !== undefined && previous !== instanceId) {
          sessions.close(previous);
        }
        instanceByCard.set(card.cardId, instanceId);
        log.bind(instanceId, card.cardId);
        out.push({
          instanceId,
          cardId: card.cardId,
          // **The display name of the manifest** — only the host can read it ✓
          name: card.manifest.name,
          url,
          connectionId,
          degraded: card.issues.some((i) => i.severity === 'error'),
          // → **Which read patterns the current board pack does not provide** ✓
          //   (`[]` when everything is provided ✓ · or when no board is
          //   connected — `missingTags` does not judge without a pack ✓).
          unsupportedTags: missingTags(card.manifest, deps.packView()),
          // **The default size the card declares for itself** (the layout.w/h of the manifest) —
          // the page uses it when it places the card in the main area (the wish of the author, the host can read the manifest)
          ...(card.manifest.layout === undefined
            ? {}
            : {
                layout: {
                  w: card.manifest.layout.w ?? 3,
                  h: card.manifest.layout.h ?? 2,
                  ...(card.manifest.layout.min_w === undefined
                    ? {}
                    : { min_w: card.manifest.layout.min_w }),
                  ...(card.manifest.layout.min_h === undefined
                    ? {}
                    : { min_h: card.manifest.layout.min_h }),
                },
              }),
        });
      }
      // The card is gone (it was deleted) → its session has to be closed too
      const alive = new Set(cards.map((c) => c.cardId));
      for (const [cardId, instanceId] of [...instanceByCard]) {
        if (!alive.has(cardId)) {
          sessions.close(instanceId);
          instanceByCard.delete(cardId);
        }
      }
      return out;
    },
    handleRequest: (req) => sessions.handle(req),
    // ── The layout = **which cards are placed in the main area** ──
    //
    // v3: one layout, no views. Only the placed cards are in `units`; a card is
    // placed by clicking it in the card library of the second level on the left.
    // (The main area used to be empty by default. Since 2026-12-06 the reading
    // cards the board provides are laid out once, when the layout file is first
    // written — `layoutSeedIfAbsent`; from then on the layout is the person's.)
    //
    // → Only two jobs are left for the host:
    //   ① read it (the v1/v2 files are still readable ✓ in `normalizeLayout`)
    //   ② when storing, **do not lose the cells of the cards that are not installed** (a card that is uninstalled and installed again keeps its position)
    layoutGet: () => layout.get(),
    layoutRebind: (from, to) => layout.rebind(from, to),
    layoutSeedIfAbsent: () => {
      // → **File absence is the trigger** ✓ — once per data directory ✓
      //   (never "units is empty" ✗ — that would undo a deliberate cleanup ✗).
      if (layout.exists()) return false;
      const pack = deps.packView();
      const state: LayoutState = {
        ...emptyLayout(now()),
        units: seedLayout([], seedCandidates(registry, pack), deps.currentConnectionId()),
      };
      layout.set(state);
      return true;
    },
    layoutResetDefault: () => {
      const connectionId = deps.currentConnectionId();
      const installedIds = new Set(registry.cards().map((c) => c.cardId));
      const previous = layout.get();
      // → **Only the current view is replaced** ✓ — the cells of **installed**
      //   cards bound to the current connection ✓ plus their `null`-bound
      //   cells ✓ (the page edits exactly those ✓). The cells of other
      //   connections ✓ and of uninstalled cards ✓ (kept for their return ✓,
      //   whatever connection they carry ✓) stay.
      const kept = previous.units.filter(
        (u) =>
          !(
            installedIds.has(u.cardId) &&
            (u.connectionId === connectionId || u.connectionId === null)
          ),
      );
      // → **The default positions are the default positions** ✓ — the seed is
      //   laid out on an empty grid ✓ (measured while reviewing, 2026-12-06:
      //   a kept cell that sat where a default card belongs pushed the
      //   default cards aside ✗ — and "restore the default layout" promises
      //   exactly those positions ✓).
      const seeded = seedLayout([], seedCandidates(registry, deps.packView()), connectionId);
      // → **The kept cells are parked below the default workbench** ✓ — the
      //   ones that reach into it move down by its height ✓ (their order and
      //   their column stay ✓; a cell that is already below it does not move ✓).
      const bottom = seeded.reduce((lowest, unit) => Math.max(lowest, unit.y + unit.h), 0);
      const parked = kept.map((unit) =>
        bottom > 0 && unit.y < bottom ? { ...unit, y: unit.y + bottom } : unit,
      );
      const state: LayoutState = {
        ...previous,
        units: [...seeded, ...parked],
        updatedAt: now(),
      };
      layout.set(state);
      return state;
    },
    layoutSet: (input) => {
      const connectionId = deps.currentConnectionId();
      const installedCards = registry.cards();
      const installed = new Set(installedCards.map((c) => layoutKey(c.cardId, connectionId)));
      const previous = layout.get();
      const sent = normalizeLayout(input, now());
      /**
       * **A cell of an installed card sits on the connection that is current
       * now** ✓ — the page edits the cells of the connection it is shown ✓.
       *
       * → The card list of the page can be **one step behind** ✓: it was read
       *   while nothing was connected ✓ → the board connected on its own ✓ →
       *   a card placed in that moment carried the **old** connection id ✗
       *   (measured on 2026-12-06 ✓: a card placed 0.6 s after the launch was
       *   written as `(card, null)` ✗ → no instance carries `null` any more ✗
       *   → the card was not placed any more ✗ and never came back ✗).
       * → `rebind` does not cover it ✓ — it only follows a transition it
       *   **sees** ✓, and this one was already consumed ✓.
       * → A card that is **not installed** is left as it was sent ✓ (the page
       *   cannot be behind for a card it does not show ✓ — its cell is kept
       *   for its return ✓).
       */
      const installedIds = new Set(installedCards.map((c) => c.cardId));
      const state: LayoutState = {
        ...sent,
        units: sent.units.map((unit) =>
          installedIds.has(unit.cardId) && unit.connectionId !== connectionId
            ? { ...unit, connectionId }
            : unit,
        ),
      };
      const incoming = new Set(state.units.map((u) => layoutKey(u.cardId, u.connectionId)));
      // **A card that is not installed** (uninstalled but the user placed it) → keep its cell, so the position is still there when it comes back
      const kept = previous.units.filter(
        (u) => !installed.has(layoutKey(u.cardId, u.connectionId)) && !incoming.has(layoutKey(u.cardId, u.connectionId)),
      );
      layout.set({ ...state, units: [...kept, ...state.units], updatedAt: now() });
    },
    refresh: () => {
      registry.refresh();
    },
    captureCspViolation: (details) => log.attributeCspViolation(details),
    stop: () => undefined,
  };
}

/* ── Two small helpers ── */

/** The key of a layout unit (`(cardId, connectionId)`) */
function layoutKey(cardId: string, connectionId: string | null): string {
  return `${cardId}::${connectionId ?? ''}`;
}

/**
 * **The cards the default workbench may place** (decision D15 ✓).
 *
 * → Installed ✓ · named in `DEFAULT_WORKBENCH` ✓ · **every read pattern the
 *   current board pack provides** ✓ (`missingTags` empty ✓ — a card the
 *   board cannot feed is not placed ✗; no board connected → nothing is
 *   judged ✓ and the pack-less `null` passes every card ✓).
 * → The size is the manifest's own (`layout.w/h` ✓ — the wish of the author;
 *   the seed uses the size of the `DEFAULT_WORKBENCH` entry ✓).
 */
function seedCandidates(
  registry: CardRegistry,
  pack: PackView | null,
): { cardId: string; w: number; h: number }[] {
  return registry
    .cards()
    .filter((c) => DEFAULT_WORKBENCH.some((entry) => entry.cardId === c.cardId))
    .filter((c) => missingTags(c.manifest, pack).length === 0)
    .map((c) => ({
      cardId: c.cardId,
      w: c.manifest.layout?.w ?? 3,
      h: c.manifest.layout?.h ?? 2,
    }));
}

/** The static files of the shell (`cockpit://app/…`) */
function serveShell(url: URL, shellDir: string | undefined, shellCsp: string | undefined): Response {
  if (shellDir === undefined) return new Response('not found', { status: 404 });
  const rel = url.pathname === '/' || url.pathname === '' ? 'index.html' : url.pathname.slice(1);
  // **The directory of the shell has to be protected against traversal as well** (it serves the build output, not a card)
  const resolved = resolve(shellDir, rel);
  if (resolved !== shellDir && !resolved.startsWith(shellDir + sep)) {
    return new Response('forbidden', { status: 403 });
  }
  if (!existsSync(resolved)) return new Response('not found', { status: 404 });
  const body = readFileSync(resolved);
  const headers: Record<string, string> = { 'Content-Type': mimeFor(resolved) };
  if (shellCsp !== undefined) headers['Content-Security-Policy'] = shellCsp;
  return new Response(body, { status: 200, headers });
}

function loadManifestOf(dir: string): ReturnType<typeof parseManifest> {
  const raw = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as unknown;
  return parseManifest(raw, dir);
}

function validateManifest(
  manifest: Parameters<typeof validateCard>[0],
  dir: string,
  registry: CardRegistry,
  availableWorkflows?: () => string[] | null,
  availableActions?: () => string[] | null,
): ReturnType<typeof validateCard> {
  return validateCard(manifest, {
    // **Offline**: the board is unreachable → the existence of the actions and the tags is "not verified", not "invalid"
    availableTags: null,
    // **The action table** ✓ — **do not hard-code `null` again** ✓ (fixed on 2026-11-19 ✓)
    //
    // → Before it was **always** `null` ✓ → **rule 5 always took the "not verified" branch** ✓ →
    //   **every card that can write to the board was "degraded" as soon as it was installed** ⚠️
    // → while the MCP `validate_card` route gives the **real table** ✓ → **one product, two answers** ✗
    // → **invisible during development** ✗ (that route has the real table ✓) → **only exposed after the installation** ✗
    //
    // → **Once a board pack is bound the real table is given** ✓ (`null` only means **truly offline** ✓)
    availableActions: availableActions?.() ?? null,
    // **The host knows the workflow ids itself** ✓ (unlike the board, they are only found out when it is connected ✓)
    availableWorkflows: availableWorkflows?.() ?? null,
    // Rule 2 compares the **id of the manifest**, and it **has to exclude itself**:
    // Comparing the directory name means that a card **that changes one file** (a hot update always triggers one refresh)
    // judges itself a "duplicate" in the second refresh → the card becomes degraded for no reason.
    installedCardIds: registry
      .cards()
      .filter((c) => c.dir !== dir)
      .map((c) => c.manifest.id),
    fileExists: (rel) => existsSync(join(dir, rel)),
  });
}

/** When the theme changes, the new alias values are pushed to all the cards (the iframe is not reloaded) */
export function themePush(theme: ThemeName): Record<string, string> {
  return aliasVars(theme);
}
