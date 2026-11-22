import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { McpServer, failureReasonOf, toolFailureEnvelope } from '../../../src/main/mcp/server';
import type { McpHostDeps } from '../../../src/main/mcp/host';
import { makeError, type AppErrorPayload } from '../../../src/shared/errors';
import { PermissionStore } from '../../../src/main/permissions/policy';
import { WorkflowRegistry } from '../../../src/main/workflows/registry';
import { WorkflowService } from '../../../src/main/workflows/service';
import { TargetRegistry } from '../../../src/main/workflows/targets';
import type { ConnectionProfile } from '../../../src/main/profiles/schema';
import type { Connection, ExecResult } from '../../../src/main/hal/connection';

/**
 * The JSON-RPC layer of MCP and the workflow tools (contract `spec/04` §2.4 /
 * §7.1).
 *
 * The protocol follows the official MCP specification (2025-06-18):
 *
 * - `initialize` → returns `protocolVersion` / `capabilities` / `serverInfo`;
 * - `notifications/initialized` → **202 with an empty body** (specification,
 *   "Sending Messages", item 4);
 * - `tools/list` → the tool list (with `inputSchema`);
 * - `tools/call` → calls a tool;
 * - an unknown method → the JSON-RPC error `-32601`.
 *
 * The boundary on the tool side (spelled out in contract §2.4):
 *
 * - `list_workflows` **returns only the id, the name and the input
 *   declarations** — **not the topology** (which role connects to which
 *   machine is not something an unauthorised party may see);
 * - `workflow_status` is a **reduced projection** (`03` §7.7), not a copy of
 *   the whole thing;
 * - **the tool that passed on a confirmation request is gone**.
 */

/**
 * **The version the server is given** ✓ — a value nobody would write into the
 * code ✓ → **a literal would fail the criterion** ✓.
 */
const TEST_VERSION = '1.2.3';

let dir: string;
let service: WorkflowService;
let registry: WorkflowRegistry;

const PACK_YAML = `apiVersion: devboard/v1
kind: Workflow
id: demo.run
name: demo workflow
version: 1.0.0
inputs:
  project: { type: string, required: true, maxLength: 50 }
roles:
  build:
    purpose: the guest
    profile: guest
steps:
  - id: hello
    kind: exec
    role: build
    cmd: 'echo {input:project}'
`;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cockpit-mcp-'));
  const workflowsDir = join(dir, 'workflows');
  mkdirSync(workflowsDir, { recursive: true });
  writeFileSync(join(workflowsDir, 'demo.yaml'), PACK_YAML, 'utf8');

  const profile: ConnectionProfile = {
    id: 'guest',
    label: 'the guest',
    transport: 'ssh',
    options: { host: '10.0.0.2' },
  };
  const conn = {
    id: 'guest',
    transport: 'ssh',
    capabilities: () => ({ exec: true, files: true, exitCode: true, pty: false }),
    open: async () => undefined,
    close: async () => undefined,
    exec: async (): Promise<ExecResult> => ({
      exitCode: 0,
      stdout: 'hi',
      stderr: '',
      durationMs: 1,
      timedOut: false,
    }),
    pull: async () => undefined,
    push: async () => undefined,
    list: async () => [],
    openSession: async () => {
      throw new Error('no session');
    },
  } as unknown as Connection;

  registry = new WorkflowRegistry({
    dirs: [workflowsDir],
  });
  registry.scan();

  const targets = new TargetRegistry({
    profileFor: (id) => (id === 'guest' ? profile : undefined),
    createConnection: () => conn,
  });
  service = new WorkflowService({
    registry,
    runDeps: {
      targets,
      profileFor: (id) => (id === 'guest' ? profile : undefined),
      audit: () => 'audit-1',
    },
  });
});

function server(): McpServer {
  return new McpServer({ workflows: service, permissions: permissionsStore(), version: TEST_VERSION });
}

/** **The unified permission area** ✓ (the gate of the agent side ✓) */
let storeSeq = 0;
function permissionsStore(): PermissionStore {
  // → **one file per store** ✓ (the store persists ✓ — a shared file would
  //   leak the settings of one case into the next one ✗)
  return new PermissionStore(join(tmpdir(), `cockpit-perm-server-${process.pid}-${storeSeq++}.json`));
}

/** Sends a JSON-RPC request */
function call(method: string, params?: unknown): Promise<Record<string, unknown>> {
  return server().handle({
    jsonrpc: '2.0',
    id: 1,
    method,
    ...(params === undefined ? {} : { params: params as Record<string, unknown> }),
  }) as Promise<Record<string, unknown>>;
}


/** **The host dependencies** ✓ (the read-side tools need a host to be listed** ✓) */
function hostDeps(): McpHostDeps {
  return {
    pack: () => null,
    readings: () => [],
    history: () => [],
    refreshTag: async () => undefined,
    profiles: () => [],
    capabilities: () => ({ exec: true, pty: false, files: true, exitCode: true }),
    connected: () => false,
    // **the connection of the current runtime** (**null when there is none**)
    currentProfileId: () => null,
    cards: () => [],
    cardDir: () => null,
    validateCard: () => ({
      ok: true,
      errors: [],
      warnings: [],
      resolved: { tags: [], actions: [], layout: null, missing_tags: [], missing_actions: [] },
    }),
    cardLog: () => [],
    layout: () => ({ version: 3, units: [], density: 'comfortable', updatedAt: 0 }),
    saveLayout: () => undefined,
    actions: {} as never,
  };
}

/** **a server with the host dependencies** (the read-side tools need a host to be listed) */
function serverWithHost(): McpServer {
  return new McpServer({
    workflows: service,
    permissions: permissionsStore(),
    version: TEST_VERSION,
    host: hostDeps(),
  });
}

/**
 * **A server that collects the failures it reports** ✓ (the hook of the
 * server options ✓).
 *
 * → **The main process wires the same hook once** ✓ (`src/main/index.ts` ✓) →
 *   it records the failure in the error log ✓ and pushes it to the interface ✓.
 */
function collectingServer(): { server: McpServer; errors: AppErrorPayload[] } {
  const errors: AppErrorPayload[] = [];
  const server = new McpServer({
    workflows: service,
    permissions: permissionsStore(),
    version: TEST_VERSION,
    onError: (payload) => {
      errors.push(payload);
    },
  });
  return { server, errors };
}

/**
 * **Calls a tool the way the agent does** ✓ (`tools/call` ✓) and gives the
 * body back ✓ (**the text the agent reads** ✓).
 */
async function callTool(
  mcp: McpServer,
  name: string,
  args: Record<string, unknown> = {},
): Promise<{ text: string; isError: boolean }> {
  const res = (await mcp.handle({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name, arguments: args },
  })) as { result?: { content?: { text?: string }[]; isError?: boolean } };
  const content = res.result?.content ?? [];
  return { text: content[0]?.text ?? '', isError: res.result?.isError === true };
}

describe('MCP · initialize', () => {
  it('**it returns protocolVersion / capabilities / serverInfo**', async () => {
    const res = await call('initialize', { protocolVersion: '2025-06-18' });
    const result = res['result'] as Record<string, unknown>;
    expect(result['protocolVersion']).toBe('2025-06-18');
    expect(result['capabilities']).toBeTruthy();
    expect((result['serverInfo'] as Record<string, unknown>)['name']).toBeTruthy();
  });

  it('**the tools capability is declared** (the specification: a server that offers tools **MUST** declare it)', async () => {
    const res = await call('initialize', { protocolVersion: '2025-06-18' });
    const caps = (res['result'] as Record<string, unknown>)['capabilities'] as Record<string, unknown>;
    expect(caps['tools']).toBeTruthy();
  });

  it('**the client asks for a version we do not support → we return the one we do** (specification, "Version Negotiation")', async () => {
    const res = await call('initialize', { protocolVersion: '1999-01-01' });
    const result = res['result'] as Record<string, unknown>;
    expect(result['protocolVersion']).toBe('2025-06-18');
  });

  /**
   * **The version the agent sees is the one of this application.**
   *
   * → The agent reads `serverInfo.version` ✓ and believes it ✓ → a version
   *   written into the code ✓ is a version that lies ✓ (the next release
   *   would carry the version of the one before ✓).
   * → The criterion asks for **a version nobody would write in the code** ✓
   *   (the one the test gives ✓) → **a literal would fail it** ✓.
   */
  it('**serverInfo carries the version the application gives** (**not a version written in here** ✓)', async () => {
    const res = await call('initialize', { protocolVersion: '2025-06-18' });
    const info = (res['result'] as Record<string, unknown>)['serverInfo'] as Record<string, unknown>;
    expect(info['version']).toBe(TEST_VERSION);
  });
});

describe('MCP · notifications (no response)', () => {
  it('`notifications/initialized` → **it returns null** (the HTTP layer answers 202 with an empty body)', async () => {
    const res = await server().handle({
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    });
    expect(res).toBeNull();
  });
});

describe('MCP · tools/list', () => {
  it('**the list contains the three workflow tools** (**`confirm_workflow` is gone**)', async () => {
    const res = await call('tools/list');
    const tools = (res['result'] as Record<string, unknown>)['tools'] as {
      name: string;
      inputSchema?: unknown;
    }[];
    const names = tools.map((t) => t.name);
    expect(names).toContain('list_workflows');
    expect(names).toContain('run_workflow');
    expect(names).toContain('workflow_status');
    // **the tool that passed on a confirmation request is gone** (there is no
// "ask the operator" outcome any more)
    expect(names).not.toContain('confirm_workflow');
  });

  it('**the tool list has 19 entries** (21 → 19 — the two tools that asked the operator are gone)', async () => {
    const res = await serverWithHost().handle({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
    });
    const tools = (res?.['result'] as Record<string, unknown>)['tools'] as { name: string }[];
    expect(tools).toHaveLength(19);
    // **the two tools that asked the operator are gone**
    const names = tools.map((t) => t.name);
    expect(names).not.toContain('confirm_action');
    expect(names).not.toContain('confirm_workflow');
  });

  it('**every tool carries an inputSchema** (an agent needs it to fill the arguments)', async () => {
    const res = await call('tools/list');
    const tools = (res['result'] as Record<string, unknown>)['tools'] as {
      name: string;
      inputSchema?: unknown;
    }[];
    for (const tool of tools) {
      expect(tool.inputSchema, `${tool.name} has no inputSchema`).toBeTruthy();
    }
  });

  it('**there is no tool that cancels a workflow** (contract §2.4: whether to stop is the judgement of the operator)', async () => {
    const res = await call('tools/list');
    const tools = (res['result'] as Record<string, unknown>)['tools'] as { name: string }[];
    expect(tools.map((t) => t.name)).not.toContain('cancel_workflow');
  });
});

describe('MCP · unknown method', () => {
  it('**-32601 (the method does not exist)**', async () => {
    const res = await call('nope/nope');
    const err = res['error'] as { code: number; message: string };
    expect(err.code).toBe(-32601);
  });
});

describe('MCP · get_card_sdk_docs', () => {
  it('**it is in `tools/list`** (contract §2.3)', async () => {
    const res = await call('tools/list');
    const tools = (res['result'] as Record<string, unknown>)['tools'] as { name: string }[];
    expect(tools.map((t) => t.name)).toContain('get_card_sdk_docs');
  });

  it('**it can be called** — and **the content comes from the live code**', async () => {
    const svc = serverWithHost();
    const res = (await svc.callTool('get_card_sdk_docs', { topic: 'api' })) as {
      apiVersion: string;
      topics: string[];
      content: string;
    };
    expect(res.apiVersion).toBe('devboard/v1');
    expect(res.topics).toEqual(['api']);
    // **The name of the method comes from the API registry** (it is not copied by hand)
    expect(res.content).toContain('tags.get');
  });
});

describe('MCP · the permission area is the gate of the agent side', () => {
  it('**`run_workflow` is `denied` when the permission area does not allow it** ✓ (ADR-D47 ✓ · ADR-D48 ✓)', async () => {
    const store = permissionsStore();
    store.set('agent', 'workflow:demo.run', false);
    const mcp = new McpServer({ workflows: service, permissions: store, version: TEST_VERSION });
    const res = (await mcp.handle({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'run_workflow', arguments: { id: 'demo.run' } },
    })) as { result?: { content?: { text?: string }[] } };
    const text = res.result?.content?.[0]?.text ?? '';
    expect(text).toContain('denied');
  });

  it('**`run_workflow` runs when the permission area allows it** ✓', async () => {
    const res = (await call('tools/call', {
      name: 'run_workflow',
      arguments: { id: 'demo.run' },
    })) as { result?: { content?: { text?: string }[] } };
    const text = res.result?.content?.[0]?.text ?? '';
    expect(text).not.toContain('denied');
  });
});

describe('MCP · the three workflow tools', () => {
  it('**every response carries apiVersion** (contract §4: the version field is on every response)', async () => {
    const svc = server();
    const list = (await svc.callTool('list_workflows', {})) as unknown[];
    // **The list carries it as well** — the contract says "every response"
    expect((list[0] as Record<string, unknown>)['apiVersion']).toBe('devboard/v1');

    const started = (await svc.callTool('run_workflow', {
      id: 'demo.run',
      inputs: { project: 'x' },
    })) as Record<string, unknown>;
    expect(started['apiVersion']).toBe('devboard/v1');

    const status = (await svc.callTool('workflow_status', {
      run_id: started['run_id'],
    })) as Record<string, unknown>;
    expect(status['apiVersion']).toBe('devboard/v1');
  });

  it('`list_workflows` → **it returns only the id, the name and the input declarations** (**not the topology**)', async () => {
    const res = await server().callTool('list_workflows', {});
    const list = res as { id: string; name: string; inputs: Record<string, unknown> }[];
    expect(list).toHaveLength(1);
    expect(list[0]?.id).toBe('demo.run');
    expect(list[0]?.name).toBe('demo workflow');
    expect(list[0]?.inputs['project']).toBeTruthy();
    // **The roles and the machines may not show** (the contract says that in §2.4 — that is the **topology**)
    const dumped = JSON.stringify(list);
    expect(dumped).not.toContain('build');
    expect(dumped).not.toContain('guest');
    expect(dumped).not.toContain('ubuntu-ssh');
    // **The keys are only the ones the contract names** (contract §2.4: `[{ id, name, inputs }]`)
    // → one key more is one thing leaked more (`version` / `approved` / the topology may not be there)
    expect(Object.keys(list[0] as Record<string, unknown>).sort()).toEqual([
      'apiVersion',
      'id',
      'inputs',
      'name',
    ]);
  });

  it('`run_workflow` → **it returns a run_id**', async () => {
    const res = await server().callTool('run_workflow', {
      id: 'demo.run',
      inputs: { project: 'x' },
    });
    expect((res as { run_id: string }).run_id).toMatch(/^wf-/);
  });

  it('`run_workflow` runs a workflow **without such a pack** → **it fails** (it does not quietly run anyway)', async () => {
    const res = await server().callTool('run_workflow', {
      id: 'nobody.run',
      inputs: {},
    });
    const out = res as { ok?: boolean; reason?: string };
    expect(out.ok).toBe(false);
    expect(out.reason).toBeTruthy();
  });

  it('`workflow_status` → **a reduced projection** (**no outputs / inputs / role**)', async () => {
    const svc = server();
    const started = (await svc.callTool('run_workflow', {
      id: 'demo.run',
      inputs: { project: 'x' },
    })) as { run_id: string };
    const status = (await svc.callTool('workflow_status', {
      run_id: started.run_id,
    })) as Record<string, unknown>;
    expect(status['state']).toBeTruthy();
    expect(status['stages']).toBeTruthy();
    const dumped = JSON.stringify(status);
    // **These belong to the host side** (contract §2.4: the details stay with the host and the agent)
    expect(dumped).not.toContain('outputs');
    expect(dumped).not.toContain('inputs');
    expect(dumped).not.toContain('"role"');
    expect(dumped).not.toContain('audit_id');
  });
});

describe('MCP · the failure envelope (the code behind the same body)', () => {
  it('**the body the agent sees carries no code** ✓ (the code is host-side ✓)', async () => {
    const { server: mcp } = collectingServer();
    const { text } = await callTool(mcp, 'run_workflow', { id: 'nobody.run' });
    const body = JSON.parse(text) as { ok?: boolean; reason?: string; code?: string };
    expect(body.ok).toBe(false);
    // → **The contract §4 does not change** ✓ → the agent gets the closed
    //   reason vocabulary ✓ and nothing else ✓ → the code is for the host ✓
    //   (the log ✓ · the pop-up ✓).
    expect(body.code).toBeUndefined();
  });

  it('**a failing tool still answers `{ok:false, reason}`** ✓ (the contract §4 does not change ✓)', async () => {
    const { server: mcp, errors } = collectingServer();
    const { text } = await callTool(mcp, 'run_workflow', { id: 'nobody.run' });
    const body = JSON.parse(text) as { ok?: boolean; reason?: string };
    expect(body.ok).toBe(false);
    expect(body.reason).toBe('not_found');
    // → **the host knows about it** ✓ (that is what the envelope is for ✓)
    expect(errors).toHaveLength(1);
  });

  it('**the body is the same with and without the hook** ✓ (the agent sees no difference ✓)', async () => {
    const plain = await callTool(server(), 'run_workflow', { id: 'nobody.run' });
    const hooked = await callTool(collectingServer().server, 'run_workflow', { id: 'nobody.run' });
    expect(hooked.text).toBe(plain.text);
  });

  it('**the hook receives the envelope with the mapped code** ✓ (the reason goes through the one table ✓)', async () => {
    const { server: mcp, errors } = collectingServer();
    await callTool(mcp, 'run_workflow', { id: 'nobody.run' });
    const payload = errors[0];
    expect(payload.code).toBe('not_found');
    // → **the original reason is never lost** ✓ (the design record §5 ✓)
    expect(payload.detail?.['reason']).toBe('not_found');
    expect(payload.detail?.['raw']).toContain('no such workflow pack');
    expect(payload.detail?.['tool']).toBe('run_workflow');
    expect(payload.retryable).toBe(false);
    expect(typeof payload.at).toBe('number');
  });

  it('**a reason of the table is mapped to its code** ✓ (`invalid_params` → `IPC_INVALID_PAYLOAD` ✓)', async () => {
    const { server: mcp, errors } = collectingServer();
    await callTool(mcp, 'run_workflow', {});
    const payload = errors[0];
    expect(payload.code).toBe('IPC_INVALID_PAYLOAD');
    expect(payload.detail?.['reason']).toBe('invalid_params');
  });

  it('**a reason nobody knows lands on `UNCLASSIFIED`** ✓ (**not** on `INTERNAL` ✓)', async () => {
    const { server: mcp, errors } = collectingServer();
    // → **no card tools are wired** ✓ → the tool answers `failed` ✓
    const { text } = await callTool(mcp, 'install_card', { path: 'C:/nowhere' });
    expect((JSON.parse(text) as { reason?: string }).reason).toBe('failed');
    expect(errors[0].code).toBe('UNCLASSIFIED');
    expect(errors[0].code).not.toBe('INTERNAL');
  });

  it('**a throwing hook does not change the answer of the tool** ✓', async () => {
    const mcp = new McpServer({
      workflows: service,
      permissions: permissionsStore(),
      version: TEST_VERSION,
      onError: () => {
        throw new Error('the reporter is broken');
      },
    });
    const { text } = await callTool(mcp, 'run_workflow', { id: 'nobody.run' });
    const body = JSON.parse(text) as { ok?: boolean; reason?: string };
    expect(body.ok).toBe(false);
    expect(body.reason).toBe('not_found');
  });

  it('**a tool that succeeded reports nothing** ✓', async () => {
    const { server: mcp, errors } = collectingServer();
    await callTool(mcp, 'list_workflows', {});
    expect(errors).toHaveLength(0);
  });

  it('**a tool that answered `ok:false` without a reason is not a failure** ✓ (`validate_card` on an invalid card ✓)', async () => {
    const errors: AppErrorPayload[] = [];
    const mcp = new McpServer({
      workflows: service,
      permissions: permissionsStore(),
      version: TEST_VERSION,
      host: {
        ...hostDeps(),
        // → **the card does not validate** ✓ → the tool did its job ✓ → it is
        //   not an error of the tool ✗
        validateCard: () => ({
          ok: false,
          errors: [{ severity: 'error', rule: 1, path: 'manifest.json', message: 'the id is missing' }],
          warnings: [],
          resolved: { tags: [], actions: [], layout: null, missing_tags: [], missing_actions: [] },
        }),
      },
      onError: (payload) => {
        errors.push(payload);
      },
    });
    const { text } = await callTool(mcp, 'validate_card', { path: 'C:/card' });
    expect((JSON.parse(text) as { ok?: boolean }).ok).toBe(false);
    expect(errors).toHaveLength(0);
  });

  it('**a thrown tool keeps its original reason in the envelope** ✓ (the body stays the closed vocabulary ✓)', async () => {
    const errors: AppErrorPayload[] = [];
    const mcp = new McpServer({
      workflows: service,
      permissions: permissionsStore(),
      version: TEST_VERSION,
      host: {
        ...hostDeps(),
        refreshTag: async () => {
          // → **the reason of the layer** ✓ (`reasonOf` collapses it into
          //   `failed` for the body ✓ — the original is the richer one ✓)
          throw makeError('CONN_TIMEOUT', 'the round trip did not come back', {
            detail: { reason: 'timeout' },
          });
        },
      },
      onError: (payload) => {
        errors.push(payload);
      },
    });
    const { text, isError } = await callTool(mcp, 'sample_tag', { name: 'cpu.temp', n: 1 });
    const body = JSON.parse(text) as { ok?: boolean; reason?: string };
    // → **the body does not change** ✓ (contract §4 ✓ — the closed reason vocabulary ✓)
    expect(body.ok).toBe(false);
    expect(body.reason).toBe('failed');
    expect(isError).toBe(true);
    // → **the original reason is in the envelope** ✓ (the code is the one
    //   the layer reported ✓ — the **precise** one ✓ → the reason is only the
    //   coarse shape ✓ → running it through the table would throw the
    //   precise code away ✗).
    expect(errors[0].code).toBe('CONN_TIMEOUT');
    expect(errors[0].detail?.['reason']).toBe('timeout');
  });
});

describe('MCP · the envelope of a failure (the pure mapping)', () => {
  it('**the reasons of the table go to their code** ✓', () => {
    expect(toolFailureEnvelope('not_found').code).toBe('not_found');
    expect(toolFailureEnvelope('denied').code).toBe('denied');
    expect(toolFailureEnvelope('timeout').code).toBe('timeout');
    expect(toolFailureEnvelope('device_absent').code).toBe('device_absent');
    expect(toolFailureEnvelope('invalid_params').code).toBe('IPC_INVALID_PAYLOAD');
    expect(toolFailureEnvelope('busy').code).toBe('CONN_BUSY');
  });

  it('**a reason nobody knows lands on `UNCLASSIFIED`** ✓ (**not** on `INTERNAL` ✓)', () => {
    expect(toolFailureEnvelope('quota_exceeded').code).toBe('UNCLASSIFIED');
    expect(toolFailureEnvelope('unknown_method').code).toBe('UNCLASSIFIED');
    expect(toolFailureEnvelope('something nobody has heard of').code).not.toBe('INTERNAL');
  });

  it('**the original reason goes into the detail** ✓ (the code alone does not say what the tool said ✓)', () => {
    const payload = toolFailureEnvelope('out_of_domain', {
      message: 'the value is not in the range of the tag',
      tool: 'execute_action',
    });
    expect(payload.detail?.['reason']).toBe('out_of_domain');
    expect(payload.detail?.['raw']).toBe('the value is not in the range of the tag');
    expect(payload.detail?.['tool']).toBe('execute_action');
    expect(payload.detail?.['source']).toBe('generic');
    expect(payload.message).toBe('the value is not in the range of the tag');
  });

  it('**the code decides whether a retry can help** ✓ (the retryable codes are fixed ✓)', () => {
    expect(toolFailureEnvelope('timeout').retryable).toBe(true);
    expect(toolFailureEnvelope('device_absent').retryable).toBe(true);
    expect(toolFailureEnvelope('not_found').retryable).toBe(false);
    expect(toolFailureEnvelope('denied').retryable).toBe(false);
  });

  it('**a failure without a text still has a message** ✓ (the log needs one line ✓)', () => {
    const payload = toolFailureEnvelope('failed', { tool: 'install_card' });
    expect(payload.message).toContain('install_card');
    expect(payload.message).toContain('failed');
    expect(payload.detail?.['reason']).toBe('failed');
  });

  it('**a failure is `ok:false` *and* a reason** ✓ (a tool that answered `ok:false` without a reason did its job ✓)', () => {
    expect(failureReasonOf({ ok: false, reason: 'not_found' })).toBe('not_found');
    expect(failureReasonOf({ ok: false })).toBeUndefined();
    expect(failureReasonOf({ ok: true, reason: 'not_found' })).toBeUndefined();
    expect(failureReasonOf([{ ok: false, reason: 'not_found' }])).toBeUndefined();
    expect(failureReasonOf('not_found')).toBeUndefined();
    expect(failureReasonOf(null)).toBeUndefined();
  });
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});
