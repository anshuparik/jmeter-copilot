import * as vscode from 'vscode';
import { JtlParser } from '../jmeter/jtlParser';
import { TestRun, SampleResult } from '../model/types';

export type ResultsPanelMessage =
  | { type: 'running'; sampleCount: number }
  | { type: 'live'; summary: { total: number; passed: number; failed: number }; samples?: SampleResult[] }
  | { type: 'results'; run: TestRun }
  | { type: 'plan'; path: string }
  | { type: 'error'; message: string }
  | { type: 'clear' };

interface WebviewTreeItem {
  path: number[];
  label?: string;
  success?: boolean;
  responseCode?: string;
  subResults?: WebviewTreeItem[];
}

type FilterMode = 'all' | 'failed';

const PAGE_SIZE = 500;
const LIVE_PREVIEW_LIMIT = 200;

function sampleHasFailure(sample: SampleResult): boolean {
  if (sample.success === false) return true;
  if (sample.subResults) {
    for (const sub of sample.subResults) {
      if (sampleHasFailure(sub)) return true;
    }
  }
  return false;
}

function sampleMatchesSearch(sample: SampleResult, query: string): boolean {
  if (!query) return true;
  if (sample.label && sample.label.toLowerCase().includes(query)) return true;
  if (sample.responseCode && sample.responseCode.toLowerCase().includes(query)) return true;
  if (sample.subResults) {
    for (const sub of sample.subResults) {
      if (sampleMatchesSearch(sub, query)) return true;
    }
  }
  return false;
}

function findFirstFailingPath(samples: SampleResult[], currentPath: number[] = []): number[] | undefined {
  for (let i = 0; i < samples.length; i++) {
    const path = [...currentPath, i];
    if (samples[i].success === false) return path;
    const sub = samples[i].subResults;
    if (sub && sub.length > 0) {
      const found = findFirstFailingPath(sub, path);
      if (found) return found;
    }
  }
  return undefined;
}

function toWebviewTreeItem(sample: SampleResult, path: number[]): WebviewTreeItem {
  return {
    path,
    label: sample.label,
    success: sample.success,
    responseCode: sample.responseCode,
    subResults: sample.subResults && sample.subResults.length > 0
      ? sample.subResults.map((sub, idx) => toWebviewTreeItem(sub, [...path, idx]))
      : undefined
  };
}

export class ResultsPanel implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private isWebviewReady = false;
  private pendingStateMessage: ResultsPanelMessage | undefined;
  private lastStateMessage: ResultsPanelMessage | undefined;
  private currentPlan: string | undefined;
  private currentRun: TestRun | undefined;
  private liveSamples: SampleResult[] = [];
  private readonly _onDidReceiveMessage = new vscode.EventEmitter<any>();
  public readonly onDidReceiveMessage = this._onDidReceiveMessage.event;

  constructor() {}

  public createOrShow(): void {
    if (this.panel) {
      this.panel.reveal(vscode.ViewColumn.Beside);
      return;
    }

    this.isWebviewReady = false;
    const panel = vscode.window.createWebviewPanel('jmeterResults', 'JMeter Results', vscode.ViewColumn.Beside, {
      enableScripts: true,
      retainContextWhenHidden: true
    });
    panel.webview.onDidReceiveMessage((message) => {
      void this.handleWebviewMessage(message);
    });
    panel.onDidDispose(() => {
      this.panel = undefined;
      this.isWebviewReady = false;
    });
    panel.webview.html = this.getHtml();
    this.panel = panel;
  }

  public clear(): void {
    this.postMessage({ type: 'clear' });
  }

  public dispose(): void {
    this.panel?.dispose();
  }

  public postMessage(message: ResultsPanelMessage): void {
    if (message.type === 'plan') {
      this.currentPlan = message.path;
      if (this.panel && this.isWebviewReady) {
        this.panel.webview.postMessage(message);
      }
      return;
    }

    if (message.type === 'clear') {
      this.currentRun = undefined;
      this.liveSamples = [];
      this.lastStateMessage = message;
    } else if (message.type === 'results') {
      this.currentRun = message.run;
      this.liveSamples = [];
      this.lastStateMessage = message;
    } else if (message.type === 'live') {
      if (message.samples) {
        this.liveSamples = message.samples;
      }
      this.lastStateMessage = message;
    } else {
      this.lastStateMessage = message;
    }

    if (!this.panel || !this.isWebviewReady) {
      this.pendingStateMessage = message;
      return;
    }

    void this.dispatchToWebview(message);
  }

  private async handleWebviewMessage(message: any): Promise<void> {
    if (!message || typeof message.command !== 'string') {
      return;
    }

    if (message.command === 'ready') {
      this.isWebviewReady = true;
      if (this.currentPlan && this.panel) {
        this.panel.webview.postMessage({ type: 'plan', path: this.currentPlan });
      }
      const toFlush = this.pendingStateMessage ?? this.lastStateMessage;
      this.pendingStateMessage = undefined;
      if (toFlush) {
        await this.dispatchToWebview(toFlush);
      }
      return;
    }

    if (message.command === 'requestPage') {
      const source = this.currentRun?.samples ?? this.liveSamples;
      const offset = typeof message.offset === 'number' && message.offset >= 0 ? message.offset : 0;
      const limit = typeof message.limit === 'number' && message.limit > 0 ? message.limit : PAGE_SIZE;
      const filter: FilterMode = message.filter === 'failed' ? 'failed' : 'all';
      const search = typeof message.search === 'string' ? message.search : '';
      const append = Boolean(message.append);
      const page = this.querySamplesPage(source, offset, limit, filter, search);
      this.panel?.webview.postMessage({
        type: 'resultsPage',
        items: page.items,
        totalMatching: page.totalMatching,
        offset,
        append
      });
      return;
    }

    if (message.command === 'getSampleDetail') {
      const path = Array.isArray(message.path) ? message.path : undefined;
      if (!path || path.length === 0) return;
      const source = this.currentRun?.samples ?? this.liveSamples;
      const sample = await this.resolveSampleByPath(source, path, this.currentRun?.jtlPath);
      if (sample) {
        this.panel?.webview.postMessage({ type: 'sampleDetail', path, sample });
      }
      return;
    }

    this._onDidReceiveMessage.fire(message);
  }

  private async dispatchToWebview(message: ResultsPanelMessage): Promise<void> {
    if (!this.panel || !this.isWebviewReady) {
      this.pendingStateMessage = message;
      return;
    }

    if (message.type === 'live') {
      const samples = message.samples;
      let previewItems: WebviewTreeItem[] | undefined;
      if (samples) {
        const start = Math.max(0, samples.length - LIVE_PREVIEW_LIMIT);
        previewItems = [];
        for (let i = start; i < samples.length; i++) {
          previewItems.push(toWebviewTreeItem(samples[i], [i]));
        }
      }
      this.panel.webview.postMessage({
        type: 'live',
        summary: message.summary,
        samples: previewItems,
        totalLiveSamples: samples?.length
      });
      return;
    }

    if (message.type === 'results') {
      const run = message.run;
      const samples = run.samples || [];
      const page = this.querySamplesPage(samples, 0, PAGE_SIZE, 'all', '');
      const firstFailPath = findFirstFailingPath(samples);
      const initialPath = firstFailPath ?? (samples.length > 0 ? [0] : undefined);
      const initialSample = initialPath ? await this.resolveSampleByPath(samples, initialPath, run.jtlPath) : undefined;

      this.panel.webview.postMessage({
        type: 'results',
        runMeta: {
          id: run.id,
          jmxPath: run.jmxPath,
          summary: run.summary
        },
        totalTopLevel: samples.length,
        failedTopLevel: page.failedCount,
        totalMatching: page.totalMatching,
        items: page.items,
        initialSelection: initialPath && initialSample ? { path: initialPath, sample: initialSample } : undefined
      });
      return;
    }

    this.panel.webview.postMessage(message);
  }

  private querySamplesPage(
    samples: SampleResult[],
    offset: number,
    limit: number,
    filter: FilterMode,
    search: string
  ): { items: WebviewTreeItem[]; totalMatching: number; failedCount: number } {
    const normalizedSearch = search.trim().toLowerCase();
    const items: WebviewTreeItem[] = [];
    let totalMatching = 0;
    let failedCount = 0;

    for (let i = 0; i < samples.length; i++) {
      const sample = samples[i];
      if (sampleHasFailure(sample)) {
        failedCount++;
      }
      if (filter === 'failed' && !sampleHasFailure(sample)) {
        continue;
      }
      if (normalizedSearch && !sampleMatchesSearch(sample, normalizedSearch)) {
        continue;
      }
      if (totalMatching >= offset && items.length < limit) {
        items.push(toWebviewTreeItem(sample, [i]));
      }
      totalMatching++;
    }

    return { items, totalMatching, failedCount };
  }

  private async resolveSampleByPath(
    samples: SampleResult[],
    path: number[],
    jtlPath?: string
  ): Promise<SampleResult | undefined> {
    if (!path.length) return undefined;
    const topSample = samples[path[0]];
    if (!topSample) return undefined;

    const hydratedTop = await JtlParser.hydrateSample(jtlPath, topSample);
    let current: SampleResult | undefined = hydratedTop;
    for (let i = 1; i < path.length; i++) {
      current = current?.subResults?.[path[i]];
      if (!current) return undefined;
    }
    return current;
  }

  private getHtml(): string {
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>JMeter Results</title>
  <style>
    :root {
      --bg-color: var(--vscode-editor-background, #1e1e1e);
      --fg-color: var(--vscode-editor-foreground, #d4d4d4);
      --panel-bg: var(--vscode-sideBar-background, #252526);
      --border-color: var(--vscode-panel-border, #3c3c3c);
      --hover-bg: var(--vscode-list-hoverBackground, #2a2d2e);
      --select-bg: var(--vscode-list-activeSelectionBackground, #04395e);
      --select-fg: var(--vscode-list-activeSelectionForeground, #ffffff);
      --pass-color: #4caf50;
      --fail-color: #f44336;
      --badge-running-bg: #d97706;
    }

    * { box-sizing: border-box; }
    body {
      font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif);
      font-size: var(--vscode-font-size, 13px);
      margin: 0;
      padding: 0;
      background: var(--bg-color);
      color: var(--fg-color);
      height: 100vh;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }

    .toolbar {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 6px 12px;
      background: var(--panel-bg);
      border-bottom: 1px solid var(--border-color);
    }

    .btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 5px 12px;
      border: none;
      border-radius: 3px;
      font-weight: 600;
      font-size: 12px;
      cursor: pointer;
      color: #ffffff;
      transition: opacity 0.2s;
    }
    .btn:hover { opacity: 0.88; }
    .btn-start { background: #2e7d32; }
    .btn-stop { background: #c62828; }
    .btn-clear { background: #424242; }

    .plan-title {
      font-weight: 600;
      margin-left: 8px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      max-width: 300px;
    }

    .status-badge {
      margin-left: auto;
      padding: 4px 10px;
      border-radius: 12px;
      font-size: 11px;
      font-weight: 600;
      background: #333;
      color: #fff;
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .status-badge.running { background: var(--badge-running-bg); }
    .status-badge.done-pass { background: #1b5e20; }
    .status-badge.done-fail { background: #b71c1c; }

    .main-container {
      display: flex;
      flex: 1;
      overflow: hidden;
    }

    .tree-pane {
      width: 420px;
      min-width: 250px;
      background: var(--panel-bg);
      border-right: 1px solid var(--border-color);
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }

    .tree-header {
      padding: 8px 12px;
      font-weight: bold;
      border-bottom: 1px solid var(--border-color);
      background: rgba(255,255,255,0.03);
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 0.5px;
    }

    .tree-controls {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 6px 8px;
      border-bottom: 1px solid var(--border-color);
      background: rgba(255,255,255,0.02);
    }

    .filter-btn {
      padding: 3px 8px;
      border: 1px solid var(--border-color);
      border-radius: 3px;
      background: transparent;
      color: var(--fg-color);
      font-size: 11px;
      cursor: pointer;
    }
    .filter-btn.active {
      background: var(--select-bg);
      color: var(--select-fg);
      border-color: transparent;
    }

    .search-input {
      flex: 1;
      min-width: 80px;
      padding: 3px 6px;
      border: 1px solid var(--border-color);
      border-radius: 3px;
      background: var(--bg-color);
      color: var(--fg-color);
      font-size: 11px;
      outline: none;
    }

    .tree-list {
      flex: 1;
      overflow-y: auto;
      padding: 4px 0;
    }

    .tree-footer {
      padding: 6px 10px;
      border-top: 1px solid var(--border-color);
      font-size: 11px;
      color: #aaa;
      display: none;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }

    .load-more-btn {
      padding: 3px 8px;
      border: 1px solid var(--border-color);
      border-radius: 3px;
      background: rgba(255,255,255,0.06);
      color: var(--fg-color);
      font-size: 11px;
      cursor: pointer;
    }
    .load-more-btn:hover { background: var(--hover-bg); }

    .tree-node {
      display: flex;
      align-items: center;
      padding: 4px 8px;
      cursor: pointer;
      user-select: none;
      font-size: 12px;
      line-height: 18px;
      border-radius: 2px;
      margin: 1px 4px;
    }
    .tree-node:hover { background: var(--hover-bg); }
    .tree-node.selected { background: var(--select-bg); color: var(--select-fg); }

    .toggle-icon {
      width: 16px;
      text-align: center;
      font-size: 10px;
      cursor: pointer;
      opacity: 0.7;
    }

    .node-icon {
      margin-right: 6px;
      font-weight: bold;
      font-size: 13px;
    }
    .icon-pass { color: var(--pass-color); }
    .icon-fail { color: var(--fail-color); }

    .node-label {
      flex: 1;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .node-code {
      font-size: 11px;
      opacity: 0.85;
      padding: 1px 5px;
      border-radius: 3px;
      background: rgba(255,255,255,0.07);
      margin-left: 6px;
    }

    .detail-pane {
      flex: 1;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      background: var(--bg-color);
    }

    .tab-bar {
      display: flex;
      background: var(--panel-bg);
      border-bottom: 1px solid var(--border-color);
    }

    .tab {
      padding: 8px 16px;
      cursor: pointer;
      border-bottom: 2px solid transparent;
      font-weight: 500;
      color: #aaa;
      user-select: none;
    }
    .tab:hover { color: #fff; }
    .tab.active {
      color: #fff;
      border-bottom-color: var(--vscode-activityBar-activeBorder, #007acc);
      background: rgba(255,255,255,0.03);
    }

    .tab-content {
      flex: 1;
      padding: 16px;
      overflow-y: auto;
      display: none;
    }
    .tab-content.active { display: block; }

    .kv-table {
      width: 100%;
      border-collapse: collapse;
      margin-bottom: 16px;
    }
    .kv-table td {
      padding: 6px 10px;
      vertical-align: top;
      border-bottom: 1px solid rgba(255,255,255,0.05);
    }
    .kv-key {
      font-weight: 600;
      width: 150px;
      color: #aaa;
    }

    .pass-text { color: var(--pass-color); font-weight: bold; }
    .fail-text { color: var(--fail-color); font-weight: bold; }

    pre.code-block {
      background: #141414;
      border: 1px solid var(--border-color);
      padding: 10px;
      border-radius: 4px;
      white-space: pre-wrap;
      word-break: break-all;
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 12px;
      margin-top: 4px;
      max-height: 400px;
      overflow-y: auto;
    }

    .banner-warning {
      background: #854d0e;
      color: #fef08a;
      padding: 8px 12px;
      border-radius: 4px;
      margin-bottom: 12px;
      font-size: 12px;
    }

    .empty-state {
      display: flex;
      align-items: center;
      justify-content: center;
      height: 100%;
      color: #888;
      font-style: italic;
    }
  </style>
</head>
<body>
  <div class="toolbar">
    <button class="btn btn-start" id="btn-start" onclick="sendCommand('start')">▶ Start</button>
    <button class="btn btn-stop" id="btn-stop" onclick="sendCommand('stop')" disabled>■ Stop</button>
    <button class="btn btn-clear" id="btn-clear" onclick="onclickClear()" disabled>Clear</button>
    <span class="plan-title" id="plan-name">No plan selected</span>
    <span class="status-badge" id="status-badge">Idle</span>
  </div>

  <div class="main-container">
    <div class="tree-pane">
      <div class="tree-header">Sampler Results</div>
      <div class="tree-controls" id="tree-controls" style="display: none;">
        <button class="filter-btn active" id="filter-all" onclick="setFilter('all')">All</button>
        <button class="filter-btn" id="filter-failed" onclick="setFilter('failed')">Failed</button>
        <input class="search-input" id="tree-search" type="text" placeholder="Filter label..." oninput="onSearchInput()" />
      </div>
      <div class="tree-list" id="tree-list">
        <div class="empty-state">No results available</div>
      </div>
      <div class="tree-footer" id="tree-footer">
        <span id="tree-footer-info"></span>
        <button class="load-more-btn" id="btn-load-more" onclick="loadMoreSamples()">Load more</button>
      </div>
    </div>

    <div class="detail-pane">
      <div class="tab-bar">
        <div class="tab active" data-tab="tab-sampler" onclick="switchTab('tab-sampler')">Sampler result</div>
        <div class="tab" data-tab="tab-request" onclick="switchTab('tab-request')">Request</div>
        <div class="tab" data-tab="tab-response" onclick="switchTab('tab-response')">Response data</div>
      </div>

      <div class="tab-content active" id="tab-sampler">
        <div class="empty-state" id="sampler-empty">Select a sampler result on the left to view details</div>
        <div id="sampler-details" style="display: none;">
          <table class="kv-table">
            <tr><td class="kv-key">Sampler</td><td id="detail-label"></td></tr>
            <tr><td class="kv-key">Result</td><td id="detail-result"></td></tr>
            <tr><td class="kv-key">Response code</td><td id="detail-rc"></td></tr>
            <tr><td class="kv-key">Thread</td><td id="detail-thread"></td></tr>
            <tr><td class="kv-key">Load time</td><td id="detail-loadtime"></td></tr>
            <tr><td class="kv-key">Latency</td><td id="detail-latency"></td></tr>
            <tr><td class="kv-key">Timestamp</td><td id="detail-timestamp"></td></tr>
          </table>
          <div id="assertion-container"></div>
        </div>
      </div>

      <div class="tab-content" id="tab-request">
        <div class="empty-state" id="request-empty">Select a sampler result to view request details</div>
        <div id="request-details" style="display: none;">
          <table class="kv-table">
            <tr><td class="kv-key">URL</td><td id="req-url"></td></tr>
            <tr><td class="kv-key">Method</td><td id="req-method"></td></tr>
            <tr><td class="kv-key">Cookies</td><td id="req-cookies"></td></tr>
          </table>
          <h4>Request Headers</h4>
          <pre class="code-block" id="req-headers"></pre>
          <h4>Request Body / Data</h4>
          <pre class="code-block" id="req-body"></pre>
        </div>
      </div>

      <div class="tab-content" id="tab-response">
        <div class="empty-state" id="response-empty">Select a sampler result to view response data</div>
        <div id="response-details" style="display: none;">
          <div id="truncation-warning" class="banner-warning" style="display: none;">
            ⚠️ Response body was truncated to max byte limit.
          </div>
          <h4>Response Headers</h4>
          <pre class="code-block" id="res-headers"></pre>
          <h4>Response Body</h4>
          <pre class="code-block" id="res-body"></pre>
        </div>
      </div>
    </div>
  </div>

  <script>
    const vscode = acquireVsCodeApi();
    const PAGE_SIZE = 500;
    let currentItems = [];
    let totalMatching = 0;
    let totalTopLevel = 0;
    let failedTopLevel = 0;
    let currentFilter = 'all';
    let currentSearch = '';
    let searchTimer = null;
    let selectedPathKey = null;
    let selectedRowEl = null;
    let expandedMap = {};

    function sendCommand(command) {
      vscode.postMessage({ command });
    }

    function setButtons(state) {
      const start = document.getElementById('btn-start');
      const stop = document.getElementById('btn-stop');
      const clear = document.getElementById('btn-clear');
      start.disabled = state === 'running';
      stop.disabled = state !== 'running';
      clear.disabled = state !== 'done';
      start.style.opacity = start.disabled ? '0.5' : '';
      stop.style.opacity = stop.disabled ? '0.5' : '';
      clear.style.opacity = clear.disabled ? '0.5' : '';
    }

    function onclickClear() {
      sendCommand('clear');
    }

    function switchTab(tabId) {
      document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
      document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
      const activeTab = document.querySelector(\`[data-tab="\${tabId}"]\`);
      if (activeTab) activeTab.classList.add('active');
      const content = document.getElementById(tabId);
      if (content) content.classList.add('active');
    }

    function formatFilename(fullPath) {
      if (!fullPath) return 'No plan selected';
      const parts = fullPath.replace(/\\\\/g, '/').split('/');
      return parts[parts.length - 1];
    }

    function updatePlanName(path) {
      document.getElementById('plan-name').textContent = formatFilename(path);
      document.getElementById('plan-name').title = path || '';
    }

    function updateBadge(type, text) {
      const badge = document.getElementById('status-badge');
      badge.className = 'status-badge ' + (type || '');
      badge.textContent = text;
    }

    function updateFilterUI() {
      const controls = document.getElementById('tree-controls');
      controls.style.display = totalTopLevel > 0 ? 'flex' : 'none';
      const allBtn = document.getElementById('filter-all');
      const failedBtn = document.getElementById('filter-failed');
      allBtn.textContent = \`All (\${totalTopLevel})\`;
      failedBtn.textContent = \`Failed (\${failedTopLevel})\`;
      allBtn.classList.toggle('active', currentFilter === 'all');
      failedBtn.classList.toggle('active', currentFilter === 'failed');
    }

    function setFilter(mode) {
      if (currentFilter === mode) return;
      currentFilter = mode;
      updateFilterUI();
      requestPage(0, false);
    }

    function onSearchInput() {
      const input = document.getElementById('tree-search');
      currentSearch = input.value || '';
      if (searchTimer) clearTimeout(searchTimer);
      searchTimer = setTimeout(() => requestPage(0, false), 150);
    }

    function requestPage(offset, append) {
      vscode.postMessage({
        command: 'requestPage',
        offset,
        limit: PAGE_SIZE,
        filter: currentFilter,
        search: currentSearch,
        append
      });
    }

    function loadMoreSamples() {
      requestPage(currentItems.length, true);
    }

    function updateFooter(liveNote) {
      const footer = document.getElementById('tree-footer');
      const info = document.getElementById('tree-footer-info');
      const loadMoreBtn = document.getElementById('btn-load-more');

      if (liveNote) {
        footer.style.display = 'flex';
        info.textContent = liveNote;
        loadMoreBtn.style.display = 'none';
        return;
      }

      if (totalMatching > currentItems.length) {
        footer.style.display = 'flex';
        info.textContent = \`Showing \${currentItems.length} of \${totalMatching}\`;
        loadMoreBtn.style.display = 'inline-block';
      } else {
        footer.style.display = 'none';
      }
    }

    window.addEventListener('message', event => {
      const msg = event.data;
      if (!msg) return;

      if (msg.type === 'plan') {
        updatePlanName(msg.path);
      }

      if (msg.type === 'running') {
        setButtons('running');
        updateBadge('running', '⚡ Starting JMeter...');
      }

      if (msg.type === 'live') {
        setButtons('running');
        const s = msg.summary || { total: 0, passed: 0, failed: 0 };
        updateBadge('running', s.total === 0 ? '⚡ Starting JMeter... (no samples yet)' : \`⚡ Running... \${s.total} samples (\${s.failed} failed)\`);
        if (msg.samples) {
          totalTopLevel = msg.totalLiveSamples || msg.samples.length;
          failedTopLevel = s.failed || 0;
          totalMatching = msg.samples.length;
          currentItems = msg.samples;
          document.getElementById('tree-controls').style.display = 'none';
          renderTreeItems(currentItems, false);
          const note = totalTopLevel > msg.samples.length
            ? \`Live preview: latest \${msg.samples.length} of \${totalTopLevel} samples\`
            : null;
          updateFooter(note);
          if (!selectedPathKey && currentItems.length > 0) {
            const firstItem = findFirstFailingItem(currentItems) || currentItems[0];
            if (firstItem) {
              selectPath(firstItem.path, true);
            }
          }
        }
      }

      if (msg.type === 'results') {
        setButtons('done');
        const meta = msg.runMeta;
        if (meta) {
          if (meta.jmxPath) updatePlanName(meta.jmxPath);
          const sum = meta.summary || { total: 0, passed: 0, failed: 0 };
          const badgeType = sum.failed > 0 ? 'done-fail' : 'done-pass';
          updateBadge(badgeType, \`✓ Completed: \${sum.passed}/\${sum.total} passed\`);
        }
        currentFilter = 'all';
        currentSearch = '';
        const searchEl = document.getElementById('tree-search');
        if (searchEl) searchEl.value = '';
        expandedMap = {};
        selectedPathKey = null;
        selectedRowEl = null;

        totalTopLevel = msg.totalTopLevel || 0;
        failedTopLevel = msg.failedTopLevel || 0;
        totalMatching = msg.totalMatching || 0;
        currentItems = msg.items || [];
        updateFilterUI();
        renderTreeItems(currentItems, false);
        updateFooter(null);

        if (msg.initialSelection && msg.initialSelection.sample) {
          selectPath(msg.initialSelection.path, false);
          showSampleDetails(msg.initialSelection.sample);
        } else if (currentItems.length === 0) {
          resetDetails();
        }
      }

      if (msg.type === 'resultsPage') {
        const items = msg.items || [];
        totalMatching = msg.totalMatching || 0;
        if (msg.append) {
          currentItems = currentItems.concat(items);
          renderTreeItems(items, true);
        } else {
          currentItems = items;
          selectedRowEl = null;
          renderTreeItems(currentItems, false);
        }
        updateFooter(null);
      }

      if (msg.type === 'sampleDetail') {
        if (msg.path && msg.sample) {
          const key = msg.path.join('-');
          if (!selectedPathKey || selectedPathKey === key) {
            selectedPathKey = key;
            showSampleDetails(msg.sample);
          }
        }
      }

      if (msg.type === 'error') {
        setButtons('idle');
        updateBadge('', 'Error');
      }

      if (msg.type === 'clear') {
        currentItems = [];
        totalMatching = 0;
        totalTopLevel = 0;
        failedTopLevel = 0;
        selectedPathKey = null;
        selectedRowEl = null;
        expandedMap = {};
        setButtons('idle');
        updateBadge('', 'Idle');
        document.getElementById('tree-controls').style.display = 'none';
        document.getElementById('tree-footer').style.display = 'none';
        document.getElementById('tree-list').innerHTML = '<div class="empty-state">No results available</div>';
        resetDetails();
      }
    });

    function findFirstFailingItem(items) {
      for (let i = 0; i < items.length; i++) {
        if (items[i].success === false) return items[i];
        if (items[i].subResults && items[i].subResults.length > 0) {
          const found = findFirstFailingItem(items[i].subResults);
          if (found) return found;
        }
      }
      return null;
    }

    function renderTreeItems(items, append) {
      const treeContainer = document.getElementById('tree-list');
      if (!append) {
        if (!items || !items.length) {
          treeContainer.innerHTML = '<div class="empty-state">No samples recorded</div>';
          return;
        }
        treeContainer.innerHTML = '';
      }

      const frag = document.createDocumentFragment();
      for (let i = 0; i < items.length; i++) {
        frag.appendChild(createTreeNode(items[i], 0));
      }
      treeContainer.appendChild(frag);
    }

    function createTreeNode(item, level) {
      const key = item.path.join('-');
      const hasChildren = item.subResults && item.subResults.length > 0;
      const isExpanded = expandedMap[key] !== false;

      const container = document.createElement('div');
      const row = document.createElement('div');
      row.className = 'tree-node' + (selectedPathKey === key ? ' selected' : '');
      row.style.paddingLeft = \`\${(level * 16) + 8}px\`;
      row.dataset.key = key;
      if (selectedPathKey === key) {
        selectedRowEl = row;
      }

      const toggle = document.createElement('span');
      toggle.className = 'toggle-icon';
      toggle.textContent = hasChildren ? (isExpanded ? '▼' : '▶') : '';
      row.appendChild(toggle);

      const icon = document.createElement('span');
      icon.className = 'node-icon ' + (item.success !== false ? 'icon-pass' : 'icon-fail');
      icon.textContent = item.success !== false ? '✓' : 'X';
      row.appendChild(icon);

      const label = document.createElement('span');
      label.className = 'node-label';
      label.textContent = item.label || 'Unnamed Sampler';
      row.appendChild(label);

      if (item.responseCode) {
        const code = document.createElement('span');
        code.className = 'node-code';
        code.textContent = item.responseCode;
        row.appendChild(code);
      }

      row.onclick = () => {
        if (selectedRowEl && selectedRowEl !== row) {
          selectedRowEl.classList.remove('selected');
        }
        row.classList.add('selected');
        selectedRowEl = row;
        selectedPathKey = key;
        vscode.postMessage({ command: 'getSampleDetail', path: item.path });
      };

      container.appendChild(row);

      if (hasChildren) {
        let childrenDiv = null;
        const renderChildren = () => {
          childrenDiv = document.createElement('div');
          const frag = document.createDocumentFragment();
          item.subResults.forEach((sub) => {
            frag.appendChild(createTreeNode(sub, level + 1));
          });
          childrenDiv.appendChild(frag);
          container.appendChild(childrenDiv);
        };

        if (isExpanded) {
          renderChildren();
        }

        toggle.onclick = (e) => {
          e.stopPropagation();
          const currentlyExpanded = expandedMap[key] !== false;
          const nextExpanded = !currentlyExpanded;
          expandedMap[key] = nextExpanded;
          toggle.textContent = nextExpanded ? '▼' : '▶';
          if (nextExpanded) {
            if (!childrenDiv) {
              renderChildren();
            } else {
              childrenDiv.style.display = 'block';
            }
          } else if (childrenDiv) {
            childrenDiv.style.display = 'none';
          }
        };
      }

      return container;
    }

    function selectPath(pathArray, fetchDetail) {
      if (!pathArray || !pathArray.length) return;
      const key = pathArray.join('-');
      selectedPathKey = key;
      const row = document.querySelector(\`[data-key="\${key}"]\`);
      if (selectedRowEl && selectedRowEl !== row) {
        selectedRowEl.classList.remove('selected');
      }
      if (row) {
        row.classList.add('selected');
        selectedRowEl = row;
      }
      if (fetchDetail) {
        vscode.postMessage({ command: 'getSampleDetail', path: pathArray });
      }
    }

    function resetDetails() {
      document.getElementById('sampler-empty').style.display = 'flex';
      document.getElementById('sampler-details').style.display = 'none';
      document.getElementById('request-empty').style.display = 'flex';
      document.getElementById('request-details').style.display = 'none';
      document.getElementById('response-empty').style.display = 'flex';
      document.getElementById('response-details').style.display = 'none';
    }

    function nonEmptyText(value) {
      if (value === undefined || value === null) return undefined;
      if (typeof value === 'object') {
        if ('_text' in value && value._text !== undefined && value._text !== null) {
          const text = String(value._text);
          return text.trim().length > 0 ? text : undefined;
        }
        return undefined;
      }
      if (typeof value === 'string') {
        return value.trim().length > 0 ? value : undefined;
      }
      return String(value);
    }

    function showSampleDetails(sample) {
      // Sampler Tab
      document.getElementById('sampler-empty').style.display = 'none';
      document.getElementById('sampler-details').style.display = 'block';

      document.getElementById('detail-label').textContent = nonEmptyText(sample.label) || 'N/A';
      const isPass = sample.success !== false;
      document.getElementById('detail-result').innerHTML = isPass
        ? '<span class="pass-text">PASS</span>'
        : '<span class="fail-text">FAIL</span>';

      const rc = nonEmptyText(sample.responseCode) || 'N/A';
      const rm = nonEmptyText(sample.responseMessage) || '';
      document.getElementById('detail-rc').textContent = rm ? \`\${rc} \${rm}\` : rc;
      document.getElementById('detail-thread').textContent = nonEmptyText(sample.thread) || 'N/A';
      document.getElementById('detail-loadtime').textContent = sample.elapsed !== undefined ? \`\${sample.elapsed} ms\` : 'N/A';
      document.getElementById('detail-latency').textContent = sample.latency !== undefined ? \`\${sample.latency} ms\` : 'N/A';
      document.getElementById('detail-timestamp').textContent = sample.timestamp ? new Date(sample.timestamp).toLocaleString() : 'N/A';

      const assertionContainer = document.getElementById('assertion-container');
      assertionContainer.innerHTML = '';
      if (sample.assertions && sample.assertions.length > 0) {
        const header = document.createElement('h4');
        header.textContent = 'Assertion Results';
        assertionContainer.appendChild(header);
        const ul = document.createElement('ul');
        sample.assertions.forEach(a => {
          const li = document.createElement('li');
          const nameEl = document.createElement('strong');
          nameEl.textContent = nonEmptyText(a.name) || 'Assertion';
          li.appendChild(nameEl);
          li.appendChild(document.createTextNode(': '));
          const statusEl = document.createElement('span');
          statusEl.className = a.failure ? 'fail-text' : 'pass-text';
          statusEl.textContent = a.failure ? 'FAILED' : 'PASSED';
          li.appendChild(statusEl);
          const failureMsg = nonEmptyText(a.failureMessage);
          if (failureMsg) {
            li.appendChild(document.createTextNode(\` - \${failureMsg}\`));
          }
          ul.appendChild(li);
        });
        assertionContainer.appendChild(ul);
      }

      // Request Tab
      document.getElementById('request-empty').style.display = 'none';
      document.getElementById('request-details').style.display = 'block';

      document.getElementById('req-url').textContent = nonEmptyText(sample.url) || 'N/A';
      document.getElementById('req-method').textContent = nonEmptyText(sample.method) || 'N/A';
      document.getElementById('req-cookies').textContent = nonEmptyText(sample.cookies) || 'None';
      document.getElementById('req-headers').textContent = nonEmptyText(sample.requestHeader) || 'None';
      document.getElementById('req-body').textContent =
        nonEmptyText(sample.requestData) ||
        nonEmptyText(sample.samplerData) ||
        nonEmptyText(sample.queryString) ||
        'None';

      // Response Tab
      document.getElementById('response-empty').style.display = 'none';
      document.getElementById('response-details').style.display = 'block';

      document.getElementById('truncation-warning').style.display = sample.bodyTruncated ? 'block' : 'none';
      document.getElementById('res-headers').textContent = nonEmptyText(sample.responseHeader) || 'None';
      document.getElementById('res-body').textContent = nonEmptyText(sample.responseData) || 'None';
    }

    setButtons('idle');
    vscode.postMessage({ command: 'ready' });
  </script>
</body>
</html>`;
  }
}
