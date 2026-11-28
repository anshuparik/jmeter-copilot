import * as fs from 'fs';
import * as vscode from 'vscode';
import { JtlParser, IncrementalCountState } from './jmeter/jtlParser';
import { JMeterRunner } from './jmeter/runner';
import { RunStore } from './model/runStore';
import { TestRun, SampleResult } from './model/types';

export type RunStatus = 'idle' | 'running' | 'done';

export interface RunState {
  status: RunStatus;
  currentPlan?: string;
  sampleCount?: number;
  summary?: { total: number; passed: number; failed: number };
}

const LIVE_FULL_PARSE_LIMIT_BYTES = 5 * 1024 * 1024;

export class RunController implements vscode.Disposable {
  private pollTimer?: NodeJS.Timeout;
  private pollGeneration = 0;
  private lastPolledSize = -1;
  private incrementalState?: IncrementalCountState;
  private state: RunState = { status: 'idle' };
  private readonly _onDidChangeState = new vscode.EventEmitter<RunState>();
  private readonly _onDidUpdateSamples = new vscode.EventEmitter<{ total: number; passed: number; failed: number; samples?: SampleResult[] }>();
  private readonly _onDidFinish = new vscode.EventEmitter<TestRun>();

  public readonly onDidChangeState = this._onDidChangeState.event;
  public readonly onDidUpdateSamples = this._onDidUpdateSamples.event;
  public readonly onDidFinish = this._onDidFinish.event;

  constructor(private readonly runner: JMeterRunner, private readonly runStore: RunStore) {}

  public get currentState(): RunState {
    return this.state;
  }

  public async start(jmxPath: string): Promise<TestRun> {
    if (this.state.status === 'running') {
      throw new Error('A JMeter test is already running. Stop it before starting another.');
    }
    this.stopPolling();
    this.state = { status: 'running', currentPlan: jmxPath, sampleCount: 0, summary: { total: 0, passed: 0, failed: 0 } };
    this._onDidChangeState.fire(this.state);

    try {
      const run = await this.runner.run(jmxPath, (jtlPath) => this.pollFile(jtlPath));
      this.stopPolling();
      this.runStore.add(run);
      this.state = { status: 'done', currentPlan: jmxPath, summary: run.summary, sampleCount: run.summary.total };
      this._onDidChangeState.fire(this.state);
      this._onDidFinish.fire(run);
      return run;
    } catch (error) {
      this.stopPolling();
      this.state = { status: 'idle', currentPlan: jmxPath };
      this._onDidChangeState.fire(this.state);
      throw error;
    }
  }

  public stop(): void {
    this.runner.stop();
    this.stopPolling();
    if (this.state.status === 'running') {
      this.state = { status: 'idle', currentPlan: this.state.currentPlan };
      this._onDidChangeState.fire(this.state);
    }
  }

  public clear(): void {
    this.stopPolling();
    this.state = { status: 'idle' };
    this._onDidChangeState.fire(this.state);
  }

  public async pollFile(jtlPath: string): Promise<void> {
    this.stopPolling();
    const generation = this.pollGeneration;
    this.lastPolledSize = -1;
    this.incrementalState = undefined;

    const scheduleNext = (delayMs: number) => {
      if (generation !== this.pollGeneration) return;
      this.pollTimer = setTimeout(async () => {
        if (generation !== this.pollGeneration) return;
        let nextDelay = 1000;
        try {
          const result = await this.computeSummary(jtlPath);
          if (generation !== this.pollGeneration) return;
          if (result) {
            this._onDidUpdateSamples.fire(result.summary);
            if (result.largeFile) {
              nextDelay = 1500;
            }
          }
        } catch {
          // ignore polling parse errors
        }
        scheduleNext(nextDelay);
      }, delayMs);
    };

    scheduleNext(1000);
  }

  private stopPolling(): void {
    this.pollGeneration++;
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = undefined;
    }
    this.lastPolledSize = -1;
    this.incrementalState = undefined;
  }

  private async computeSummary(
    jtlPath: string
  ): Promise<{ summary: { total: number; passed: number; failed: number; samples?: SampleResult[] }; largeFile: boolean } | undefined> {
    if (!fs.existsSync(jtlPath)) {
      if (this.lastPolledSize === 0) return undefined;
      this.lastPolledSize = 0;
      return { summary: { total: 0, passed: 0, failed: 0 }, largeFile: false };
    }

    const stats = await fs.promises.stat(jtlPath);
    if (stats.size === this.lastPolledSize) {
      return undefined;
    }
    this.lastPolledSize = stats.size;

    if (stats.size > LIVE_FULL_PARSE_LIMIT_BYTES) {
      if (!this.incrementalState) {
        this.incrementalState = JtlParser.createIncrementalState();
      }
      await JtlParser.countSamplesIncremental(jtlPath, this.incrementalState);
      return {
        summary: {
          total: this.incrementalState.total,
          passed: this.incrementalState.passed,
          failed: this.incrementalState.failed
        },
        largeFile: true
      };
    }

    const samples = await this.runner.parseSampleFile(jtlPath);
    const total = samples.length;
    const passed = samples.filter((sample) => sample.success !== false).length;
    const failed = total - passed;
    return { summary: { total, passed, failed, samples }, largeFile: false };
  }

  public dispose(): void {
    this.stopPolling();
    this._onDidChangeState.dispose();
    this._onDidUpdateSamples.dispose();
    this._onDidFinish.dispose();
  }
}
