import { RunStore } from '../model/runStore';
import { RecentRunsStore } from '../model/recentRuns';
import { JMeterRunner } from '../jmeter/runner';
import { JtlParser } from '../jmeter/jtlParser';
import { SampleResult, TestRun } from '../model/types';
import { resolveRunWithFallback } from './resolveRun';

const MAX_FAILURES_IN_OUTPUT = 20;
const MAX_FAILURE_BODY_CHARS = 2000;

interface FailingEntry {
  sample: SampleResult;
  topIndex: number;
  subPath: number[];
}

function findFailingEntries(samples: SampleResult[], topIndex?: number, subPath: number[] = []): FailingEntry[] {
  const result: FailingEntry[] = [];
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const currentTop = topIndex ?? i;
    const currentSub = topIndex === undefined ? [] : [...subPath, i];
    if (s.success === false) {
      result.push({ sample: s, topIndex: currentTop, subPath: currentSub });
    }
    if (s.subResults && s.subResults.length > 0) {
      result.push(...findFailingEntries(s.subResults, currentTop, currentSub));
    }
  }
  return result;
}

function formatEntries(run: TestRun, entries: FailingEntry[]): string {
  if (!entries.length) {
    return `No failing samples found in run ${run.id} (${run.jmxPath}).`;
  }

  const header = `Run ID: ${run.id} | Plan: ${run.jmxPath} | Summary: ${run.summary.passed}/${run.summary.total} passed, ${run.summary.failed} failed`;
  const shown = entries.slice(0, MAX_FAILURES_IN_OUTPUT);
  const body = shown
    .map(({ sample: s }) => {
      const assertionsStr = s.assertions?.map((a) => `  - Assertion (${a.name || 'unnamed'}): ${a.failureMessage || 'failed'}`).join('\n') || '';
      const rawResponse = s.responseData || 'No response data';
      const responseSnippet = rawResponse.length > MAX_FAILURE_BODY_CHARS
        ? `${rawResponse.slice(0, MAX_FAILURE_BODY_CHARS)}\n...[truncated]`
        : rawResponse;
      return `Sample: ${s.label || 'unnamed'}
Status: ${s.responseCode || 'FAIL'} ${s.responseMessage || ''}
URL: ${s.url || 'N/A'}
Thread: ${s.thread || 'N/A'}
Elapsed: ${s.elapsed ?? 0}ms, Latency: ${s.latency ?? 0}ms
${assertionsStr ? 'Assertions:\n' + assertionsStr + '\n' : ''}Response Data:
${responseSnippet}
---`;
    })
    .join('\n');

  const footer = entries.length > shown.length ? `\n...and ${entries.length - shown.length} more failing sample(s).` : '';
  return `${header}\n\n${body}${footer}`;
}

export function formatFailuresFromRun(run: TestRun): string {
  return formatEntries(run, findFailingEntries(run.samples));
}

export async function formatFailuresFromRunAsync(run: TestRun): Promise<string> {
  const entries = findFailingEntries(run.samples);
  const hydrated: FailingEntry[] = [];
  for (let i = 0; i < Math.min(entries.length, MAX_FAILURES_IN_OUTPUT); i++) {
    const entry = entries[i];
    if (entry.sample.responseData === undefined && run.jtlPath) {
      const top = run.samples[entry.topIndex];
      const fullTop = top ? await JtlParser.hydrateSample(run.jtlPath, top) : entry.sample;
      let target: SampleResult | undefined = fullTop;
      for (const idx of entry.subPath) {
        target = target?.subResults?.[idx];
      }
      hydrated.push({ ...entry, sample: target ?? entry.sample });
    } else {
      hydrated.push(entry);
    }
  }
  return formatEntries(run, [...hydrated, ...entries.slice(MAX_FAILURES_IN_OUTPUT)]);
}

export function getJmeterFailures(runStore: RunStore, runId?: string): string {
  const run = runStore.getRun(runId);
  if (!run) {
    return 'No JMeter run available.';
  }
  return formatFailuresFromRun(run);
}

export async function getJmeterFailuresAsync(
  runStore: RunStore,
  runId?: string,
  recentRunsStore?: RecentRunsStore,
  runner?: JMeterRunner,
  planPath?: string
): Promise<string> {
  const run = await resolveRunWithFallback(runStore, runId, recentRunsStore, runner, planPath);
  if (!run) {
    return 'No JMeter run available. Run a JMeter test plan first.';
  }
  return formatFailuresFromRunAsync(run);
}
