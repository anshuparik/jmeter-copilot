import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module from 'node:module';
import esbuild from 'esbuild';

const root = path.resolve(import.meta.dirname, '..');

function loadTsModule(relPath, extraVscode = {}) {
  const result = esbuild.buildSync({
    entryPoints: [path.join(root, relPath)],
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'cjs',
    external: ['vscode'],
    write: false
  });
  const code = result.outputFiles[0].text;
  const fakeVscode = {
    workspace: {
      getConfiguration: () => ({
        get: (_k, def) => def
      }),
      workspaceFolders: [],
      findFiles: async () => []
    },
    window: {
      tabGroups: { all: [] },
      activeTextEditor: undefined
    },
    Uri: {
      parse: (s) => ({ toString: () => s })
    },
    EventEmitter: class {
      constructor() {
        this.listeners = [];
        this.event = (fn) => {
          this.listeners.push(fn);
          return { dispose: () => {} };
        };
      }
      fire(v) {
        for (const fn of this.listeners) fn(v);
      }
      dispose() {
        this.listeners = [];
      }
    },
    McpHttpServerDefinition: class {
      constructor(label, uri, headers, version) {
        this.label = label;
        this.uri = uri;
        this.headers = headers;
        this.version = version;
      }
    },
    lm: {},
    ...extraVscode
  };

  const origLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'vscode') {
      return fakeVscode;
    }
    return origLoad.call(this, request, parent, isMain);
  };
  try {
    const mod = { exports: {} };
    const fn = new Function('exports', 'require', 'module', '__filename', '__dirname', code);
    fn(mod.exports, Module.createRequire(path.join(root, relPath)), mod, path.join(root, relPath), root);
    return mod.exports;
  } finally {
    Module._load = origLoad;
  }
}

test('package.json tools, chatSkills, and activationEvents stay aligned', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const toolNames = pkg.contributes.languageModelTools.map((t) => t.name);
  assert.deepEqual(toolNames, [
    'run_jmeter_test',
    'get_jmeter_failures',
    'get_jmeter_sample_detail',
    'list_jmeter_tests',
    'get_jmeter_run_status',
    'stop_jmeter_test'
  ]);

  for (const name of toolNames) {
    assert.ok(
      pkg.activationEvents.includes(`onLanguageModelTool:${name}`),
      `Missing activationEvent for ${name}`
    );
  }

  assert.ok(Array.isArray(pkg.contributes.chatSkills) && pkg.contributes.chatSkills.length > 0);
  for (const skill of pkg.contributes.chatSkills) {
    const skillPath = path.resolve(root, skill.path);
    assert.ok(fs.existsSync(skillPath), `Missing skill file: ${skillPath}`);
    const content = fs.readFileSync(skillPath, 'utf8');
    assert.match(content, /^---\r?\n[\s\S]*?name:\s*jmeter-copilot[\s\S]*?description:\s*\S+/);
  }
});

test('JtlParser handles empty XML elements without [object Object] and parses CSV', async () => {
  const { JtlParser } = loadTsModule('src/jmeter/jtlParser.ts');
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<testResults version="1.2">
<httpSample t="42" lt="10" ts="1700000000000" s="false" lb="GET /empty" rc="500" rm="Server Error" tn="Thread 1-1">
  <responseHeader class="java.lang.String"></responseHeader>
  <requestHeader class="java.lang.String"></requestHeader>
  <responseData class="java.lang.String">{"ok":false}</responseData>
  <queryString class="java.lang.String"></queryString>
  <java.net.URL>https://example.test/api</java.net.URL>
  <assertionResult>
    <name>Status Assertion</name>
    <failure>true</failure>
    <error>false</error>
    <failureMessage>Expected 200</failureMessage>
  </assertionResult>
</httpSample>
</testResults>`;

  const samples = JtlParser.parseString(xml, 10000);
  assert.equal(samples.length, 1);
  assert.equal(samples[0].label, 'GET /empty');
  assert.equal(samples[0].success, false);
  assert.equal(samples[0].requestHeader, undefined);
  assert.equal(samples[0].responseHeader, undefined);
  assert.equal(samples[0].queryString, undefined);
  assert.equal(samples[0].responseData, '{"ok":false}');
  assert.equal(samples[0].assertions.length, 1);
  assert.equal(samples[0].assertions[0].failureMessage, 'Expected 200');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jmeter-test-'));
  const csvPath = path.join(tmpDir, 'sample.jtl');
  fs.writeFileSync(
    csvPath,
    'timeStamp,elapsed,label,responseCode,responseMessage,threadName,success,Latency,URL\n' +
      '1700000000000,15,/health,200,OK,T1,true,5,http://localhost/health\n'
  );
  try {
    const csvSamples = await JtlParser.parseFileAsync(csvPath, 10000);
    assert.equal(csvSamples.length, 1);
    assert.equal(csvSamples[0].label, '/health');
    assert.equal(csvSamples[0].success, true);
    assert.equal(csvSamples[0].elapsed, 15);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('JMeterMcpServer enforces auth, origin, session validation, and serves all 6 tools', async () => {
  const { JMeterMcpServer } = loadTsModule('src/mcp/jmeterMcpServer.ts');
  const { RunStore } = loadTsModule('src/model/runStore.ts');

  const fakeRunner = {
    stopCalled: false,
    stop() {
      this.stopCalled = true;
    }
  };
  const runStore = new RunStore();
  runStore.add({
    id: 'run-123',
    jmxPath: 'C:/tests/demo.jmx',
    jtlPath: 'C:/tests/demo.jtl',
    startedAt: 1,
    finishedAt: 2,
    samples: [],
    summary: { total: 4, passed: 3, failed: 1 }
  });

  const server = new JMeterMcpServer(fakeRunner, runStore, undefined, undefined, '0.1.16');
  try {
    const url = await server.ensureStarted();
    const authHeaders = { ...server.getAuthHeaders(), 'Content-Type': 'application/json' };

    const unauthRes = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })
    });
    assert.equal(unauthRes.status, 401);

    const badOriginRes = await fetch(url, {
      method: 'POST',
      headers: { ...authHeaders, Origin: 'https://evil.example' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })
    });
    assert.equal(badOriginRes.status, 403);

    const initRes = await fetch(url, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-03-26' }
      })
    });
    assert.equal(initRes.status, 200);
    const sessionId = initRes.headers.get('mcp-session-id');
    assert.ok(sessionId);
    const initJson = await initRes.json();
    assert.equal(initJson.result.serverInfo.version, '0.1.16');
    assert.ok(typeof initJson.result.instructions === 'string' && initJson.result.instructions.includes('JMeter Copilot'));

    const staleSessionRes = await fetch(url, {
      method: 'POST',
      headers: { ...authHeaders, 'Mcp-Session-Id': 'non-existent-session' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    });
    assert.equal(staleSessionRes.status, 404);

    const listRes = await fetch(url, {
      method: 'POST',
      headers: { ...authHeaders, 'Mcp-Session-Id': sessionId },
      body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' })
    });
    assert.equal(listRes.status, 200);
    const listJson = await listRes.json();
    const mcpToolNames = listJson.result.tools.map((t) => t.name);
    assert.deepEqual(mcpToolNames, [
      'list_jmeter_tests',
      'run_jmeter_test',
      'get_jmeter_failures',
      'get_jmeter_sample_detail',
      'get_jmeter_run_status',
      'stop_jmeter_test'
    ]);

    const statusRes = await fetch(url, {
      method: 'POST',
      headers: { ...authHeaders, 'Mcp-Session-Id': sessionId },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'get_jmeter_run_status', arguments: {} }
      })
    });
    const statusJson = await statusRes.json();
    assert.equal(statusJson.result.isError, false);
    assert.match(statusJson.result.content[0].text, /Latest Run: run-123/);

    const stopRes = await fetch(url, {
      method: 'POST',
      headers: { ...authHeaders, 'Mcp-Session-Id': sessionId },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'stop_jmeter_test', arguments: {} }
      })
    });
    const stopJson = await stopRes.json();
    assert.equal(stopJson.result.isError, false);
    assert.equal(fakeRunner.stopCalled, true);
  } finally {
    server.dispose();
  }
});
