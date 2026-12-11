import * as crypto from 'crypto';
import * as http from 'http';
import * as vscode from 'vscode';
import { JMeterRunner } from '../jmeter/runner';
import { RunController } from '../runController';
import { RecentRunsStore } from '../model/recentRuns';
import { RunStore } from '../model/runStore';
import { getJmeterFailuresAsync } from '../tools/getJmeterFailures';
import { getJmeterSampleDetailAsync } from '../tools/getJmeterSampleDetail';
import { listJmeterTests } from '../tools/listJmeterTests';
import { resolveToolPlanPath, runJmeterTest } from '../tools/runJmeterTest';
import { getJmeterRunStatusAsync, stopJmeterTest } from '../tools/runStatus';

const MAX_REQUEST_BODY_BYTES = 1024 * 1024;
const MCP_SERVER_INSTRUCTIONS =
  'JMeter Copilot VS Code extension MCP server. Use these tools (list_jmeter_tests, run_jmeter_test, get_jmeter_failures, get_jmeter_sample_detail, get_jmeter_run_status, stop_jmeter_test) to list, run, inspect, stop, and verify .jmx plans instead of executing jmeter/jmeter.bat via shell. Do not call extensions_manage to check VS Code extensions.';

function isLocalhostHostOrOrigin(value: string | undefined): boolean {
  if (!value) {
    return true;
  }
  try {
    const parsed = value.includes('://') ? new URL(value) : new URL(`http://${value}`);
    const host = parsed.hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, any>;
}

const MCP_TOOLS = [
  {
    name: 'list_jmeter_tests',
    description: 'List all discovered JMeter (.jmx) test plan file paths in the workspace or open editor tabs via the JMeter Copilot VS Code extension.',
    inputSchema: {
      type: 'object',
      properties: {},
      required: []
    }
  },
  {
    name: 'run_jmeter_test',
    description: 'Run a JMeter (.jmx) test plan through the JMeter Copilot VS Code extension (updating the Results UI) and return pass/fail summary.',
    inputSchema: {
      type: 'object',
      properties: {
        planPath: {
          type: 'string',
          description: 'Absolute, workspace-relative, or filename path to the .jmx file (optional if one .jmx is active/present)'
        },
        description: {
          type: 'string',
          description: 'Optional description of why the test is being run'
        }
      },
      required: []
    }
  },
  {
    name: 'get_jmeter_failures',
    description: 'Get failed sampler results, assertions, status codes, and response snippets from the latest or specified JMeter Copilot run.',
    inputSchema: {
      type: 'object',
      properties: {
        runId: {
          type: 'string',
          description: 'Optional JMeter run ID; defaults to the latest run'
        },
        planPath: {
          type: 'string',
          description: 'Optional JMX file path or filename to match the latest run for that plan'
        }
      },
      required: []
    }
  },
  {
    name: 'get_jmeter_sample_detail',
    description: 'Get detailed request/response headers, body, URL, method, timing, and assertions for a specific JMeter Copilot sample label.',
    inputSchema: {
      type: 'object',
      properties: {
        label: {
          type: 'string',
          description: 'Sampler label to inspect'
        },
        runId: {
          type: 'string',
          description: 'Optional JMeter run ID; defaults to the latest run'
        },
        planPath: {
          type: 'string',
          description: 'Optional JMX file path or filename to match the latest run for that plan'
        }
      },
      required: ['label']
    }
  },
  {
    name: 'get_jmeter_run_status',
    description: 'Check whether JMeter Copilot currently has an active running test or is idle, along with sample counts and the latest run summary.',
    inputSchema: {
      type: 'object',
      properties: {},
      required: []
    }
  },
  {
    name: 'stop_jmeter_test',
    description: 'Stop the currently running JMeter test execution started by the JMeter Copilot VS Code extension.',
    inputSchema: {
      type: 'object',
      properties: {},
      required: []
    }
  }
];

export class JMeterMcpServer implements vscode.Disposable {
  private server: http.Server | undefined;
  private port: number | undefined;
  private readonly authToken = crypto.randomBytes(24).toString('hex');
  private readonly sessions = new Set<string>();
  private startPromise: Promise<string> | undefined;

  constructor(
    private readonly runner: JMeterRunner,
    private readonly runStore: RunStore,
    private readonly runController?: RunController,
    private readonly recentRunsStore?: RecentRunsStore,
    private readonly version = '0.1.16'
  ) {}

  public getAuthHeaders(): Record<string, string> {
    return { Authorization: `Bearer ${this.authToken}` };
  }

  public async ensureStarted(): Promise<string> {
    if (this.port !== undefined) {
      return `http://127.0.0.1:${this.port}/mcp`;
    }
    if (this.startPromise) {
      return this.startPromise;
    }

    this.startPromise = new Promise<string>((resolve, reject) => {
      const server = http.createServer((req, res) => {
        void this.handleHttpRequest(req, res);
      });
      server.once('error', (err) => {
        this.startPromise = undefined;
        reject(err);
      });
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (!addr || typeof addr === 'string') {
          this.startPromise = undefined;
          reject(new Error('Failed to bind JMeter MCP server port.'));
          return;
        }
        this.server = server;
        this.port = addr.port;
        resolve(`http://127.0.0.1:${addr.port}/mcp`);
      });
    });

    return this.startPromise;
  }

  private async handleHttpRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (req.url !== '/mcp') {
      res.writeHead(404);
      res.end();
      return;
    }

    if (!isLocalhostHostOrOrigin(req.headers.host) || !isLocalhostHostOrOrigin(req.headers.origin)) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Forbidden host or origin' }));
      return;
    }

    const auth = req.headers.authorization;
    if (auth !== `Bearer ${this.authToken}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }

    const headerSessionId = typeof req.headers['mcp-session-id'] === 'string' ? req.headers['mcp-session-id'] : undefined;

    if (req.method === 'DELETE') {
      if (headerSessionId) {
        this.sessions.delete(headerSessionId);
      }
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST, DELETE' });
      res.end();
      return;
    }

    let bodyText = '';
    try {
      bodyText = await new Promise<string>((resolve, reject) => {
        const chunks: Buffer[] = [];
        let totalBytes = 0;
        let rejected = false;
        req.on('data', (chunk: Buffer) => {
          if (rejected) {
            return;
          }
          totalBytes += chunk.length;
          if (totalBytes > MAX_REQUEST_BODY_BYTES) {
            rejected = true;
            reject(new Error('PAYLOAD_TOO_LARGE'));
            req.destroy();
            return;
          }
          chunks.push(chunk);
        });
        req.on('end', () => {
          if (!rejected) {
            resolve(Buffer.concat(chunks).toString('utf8'));
          }
        });
        req.on('error', (err) => {
          if (!rejected) {
            reject(err);
          }
        });
      });
    } catch (err) {
      if (err instanceof Error && err.message === 'PAYLOAD_TOO_LARGE') {
        res.writeHead(413, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Request payload too large' } }));
        return;
      }
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Failed to read request body' } }));
      return;
    }

    let payload: JsonRpcRequest | JsonRpcRequest[];
    try {
      payload = JSON.parse(bodyText);
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }));
      return;
    }

    const isBatch = Array.isArray(payload);
    const messages: JsonRpcRequest[] = Array.isArray(payload) ? payload : [payload];

    const hasInitialize = messages.some((m) => m?.method === 'initialize');
    if (headerSessionId && !hasInitialize && !this.sessions.has(headerSessionId)) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Unknown or expired MCP session' } }));
      return;
    }
    const responses: any[] = [];
    let newSessionId: string | undefined;

    for (const msg of messages) {
      const result = await this.handleJsonRpc(msg);
      if (result.sessionId) {
        newSessionId = result.sessionId;
      }
      if (result.response !== undefined) {
        responses.push(result.response);
      }
    }

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (newSessionId) {
      headers['Mcp-Session-Id'] = newSessionId;
    } else if (typeof req.headers['mcp-session-id'] === 'string') {
      headers['Mcp-Session-Id'] = req.headers['mcp-session-id'];
    }

    if (responses.length === 0) {
      res.writeHead(202, headers);
      res.end();
      return;
    }

    res.writeHead(200, headers);
    res.end(JSON.stringify(isBatch ? responses : responses[0]));
  }

  private async handleJsonRpc(msg: JsonRpcRequest): Promise<{ response?: any; sessionId?: string }> {
    const id = msg.id;
    const hasId = id !== undefined && id !== null;
    const method = msg.method;

    if (method === 'initialize') {
      const sessionId = crypto.randomUUID();
      this.sessions.add(sessionId);
      const clientProto = typeof msg.params?.protocolVersion === 'string' ? msg.params.protocolVersion : '2025-03-26';
      return {
        sessionId,
        response: hasId
          ? {
              jsonrpc: '2.0',
              id,
              result: {
                protocolVersion: clientProto,
                capabilities: { tools: {} },
                serverInfo: { name: 'jmeter-copilot', version: this.version },
                instructions: MCP_SERVER_INSTRUCTIONS
              }
            }
          : undefined
      };
    }

    if (method === 'notifications/initialized' || !hasId) {
      return {};
    }

    if (method === 'ping') {
      return { response: { jsonrpc: '2.0', id, result: {} } };
    }

    if (method === 'tools/list') {
      return { response: { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } } };
    }

    if (method === 'tools/call') {
      const name = msg.params?.name;
      const args = (msg.params?.arguments ?? {}) as Record<string, any>;
      try {
        const text = await this.executeTool(name, args);
        return {
          response: {
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text }],
              isError: false
            }
          }
        };
      } catch (err) {
        return {
          response: {
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
              isError: true
            }
          }
        };
      }
    }

    return {
      response: {
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not found: ${String(method)}` }
      }
    };
  }

  private async executeTool(name: unknown, args: Record<string, any>): Promise<string> {
    if (name === 'list_jmeter_tests') {
      const tests = await listJmeterTests();
      return tests.length > 0 ? tests.join('\n') : 'No JMeter (.jmx) test plans found in the workspace.';
    }

    if (name === 'run_jmeter_test') {
      const resolved = await resolveToolPlanPath(typeof args.planPath === 'string' ? args.planPath : undefined);
      if (!resolved.path) {
        throw new Error(resolved.error || 'No JMeter test plan path provided.');
      }
      return await runJmeterTest(this.runController ?? this.runner, resolved.path);
    }

    if (name === 'get_jmeter_failures') {
      return await getJmeterFailuresAsync(
        this.runStore,
        typeof args.runId === 'string' ? args.runId : undefined,
        this.recentRunsStore,
        this.runner,
        typeof args.planPath === 'string' ? args.planPath : undefined
      );
    }

    if (name === 'get_jmeter_sample_detail') {
      const label = typeof args.label === 'string' ? args.label : '';
      if (!label.trim()) {
        throw new Error('Please provide a sampler label to inspect.');
      }
      return await getJmeterSampleDetailAsync(
        this.runStore,
        label,
        typeof args.runId === 'string' ? args.runId : undefined,
        this.recentRunsStore,
        this.runner,
        typeof args.planPath === 'string' ? args.planPath : undefined
      );
    }

    if (name === 'get_jmeter_run_status') {
      return await getJmeterRunStatusAsync(this.runStore, this.runController, this.recentRunsStore);
    }

    if (name === 'stop_jmeter_test') {
      return stopJmeterTest(this.runner, this.runController);
    }

    throw new Error(`Unknown tool: ${String(name)}`);
  }

  public dispose(): void {
    this.sessions.clear();
    if (this.server) {
      this.server.close();
      this.server = undefined;
    }
    this.port = undefined;
    this.startPromise = undefined;
  }
}

export function registerMcpProvider(
  context: vscode.ExtensionContext,
  runner: JMeterRunner,
  runStore: RunStore,
  runController?: RunController,
  recentRunsStore?: RecentRunsStore
): void {
  if (
    !vscode.lm ||
    typeof vscode.lm.registerMcpServerDefinitionProvider !== 'function' ||
    typeof vscode.McpHttpServerDefinition !== 'function'
  ) {
    return;
  }

  const version = typeof context.extension?.packageJSON?.version === 'string'
    ? context.extension.packageJSON.version
    : '0.1.16';
  const server = new JMeterMcpServer(runner, runStore, runController, recentRunsStore, version);
  context.subscriptions.push(server);

  const provider: vscode.McpServerDefinitionProvider<vscode.McpHttpServerDefinition> = {
    async provideMcpServerDefinitions() {
      const url = await server.ensureStarted();
      return [
        new vscode.McpHttpServerDefinition('JMeter Copilot', vscode.Uri.parse(url), server.getAuthHeaders(), version)
      ];
    },
    async resolveMcpServerDefinition(def) {
      const url = await server.ensureStarted();
      def.uri = vscode.Uri.parse(url);
      def.headers = server.getAuthHeaders();
      return def;
    }
  };

  context.subscriptions.push(
    vscode.lm.registerMcpServerDefinitionProvider('jmeter.mcpProvider', provider)
  );
}
