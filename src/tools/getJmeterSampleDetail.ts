import { RunStore } from '../model/runStore';
import { RecentRunsStore } from '../model/recentRuns';
import { JMeterRunner } from '../jmeter/runner';
import { JtlParser } from '../jmeter/jtlParser';
import { SampleResult } from '../model/types';
import { resolveRunWithFallback } from './resolveRun';

const MAX_FIELD_CHARS = 8000;

interface IndexedSample {
  sample: SampleResult;
  topIndex: number;
  subPath: number[];
}

function flattenIndexedSamples(samples: SampleResult[], topIndex?: number, subPath: number[] = []): IndexedSample[] {
  const result: IndexedSample[] = [];
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const currentTop = topIndex ?? i;
    const currentSub = topIndex === undefined ? [] : [...subPath, i];
    result.push({ sample: s, topIndex: currentTop, subPath: currentSub });
    if (s.subResults && s.subResults.length > 0) {
      result.push(...flattenIndexedSamples(s.subResults, currentTop, currentSub));
    }
  }
  return result;
}

function truncateField(value: string | undefined): string | undefined {
  if (!value || value.length <= MAX_FIELD_CHARS) return value;
  return `${value.slice(0, MAX_FIELD_CHARS)}\n...[truncated]`;
}

function sanitizeForToolOutput(sample: SampleResult): SampleResult {
  return {
    ...sample,
    responseData: truncateField(sample.responseData),
    requestData: truncateField(sample.requestData),
    samplerData: truncateField(sample.samplerData),
    responseHeader: truncateField(sample.responseHeader),
    requestHeader: truncateField(sample.requestHeader)
  };
}

function findBestMatch(allSamples: IndexedSample[], label: string): IndexedSample | undefined {
  const trimmed = label.trim();
  if (!trimmed) return undefined;
  const lower = trimmed.toLowerCase();
  return (
    allSamples.find((entry) => entry.sample.label === trimmed && entry.sample.success === false) ??
    allSamples.find((entry) => entry.sample.label === trimmed) ??
    allSamples.find((entry) => entry.sample.label?.toLowerCase() === lower && entry.sample.success === false) ??
    allSamples.find((entry) => entry.sample.label?.toLowerCase() === lower) ??
    allSamples.find((entry) => entry.sample.label?.toLowerCase().includes(lower) && entry.sample.success === false) ??
    allSamples.find((entry) => entry.sample.label?.toLowerCase().includes(lower))
  );
}

export function getJmeterSampleDetail(runStore: RunStore, label: string, runId?: string): string {
  const run = runStore.getRun(runId);
  if (!run) {
    return 'No JMeter run available.';
  }

  const allSamples = flattenIndexedSamples(run.samples);
  const match = findBestMatch(allSamples, label);
  if (!match) {
    const available = [...new Set(allSamples.map((s) => s.sample.label).filter(Boolean))].slice(0, 50).join(', ');
    return `No sample found for label: "${label}". Available labels: ${available || 'none'}`;
  }

  return JSON.stringify(sanitizeForToolOutput(match.sample), null, 2);
}

export async function getJmeterSampleDetailAsync(
  runStore: RunStore,
  label: string,
  runId?: string,
  recentRunsStore?: RecentRunsStore,
  runner?: JMeterRunner,
  planPath?: string
): Promise<string> {
  const run = await resolveRunWithFallback(runStore, runId, recentRunsStore, runner, planPath);
  if (!run) {
    return 'No JMeter run available. Run a JMeter test plan first.';
  }

  const allSamples = flattenIndexedSamples(run.samples);
  const match = findBestMatch(allSamples, label);
  if (!match) {
    const available = [...new Set(allSamples.map((s) => s.sample.label).filter(Boolean))].slice(0, 50).join(', ');
    return `No sample found for label: "${label}". Available labels: ${available || 'none'}`;
  }

  const topSample = run.samples[match.topIndex];
  const hydratedTop = topSample ? await JtlParser.hydrateSample(run.jtlPath, topSample) : match.sample;
  let targetSample: SampleResult | undefined = hydratedTop;
  for (const idx of match.subPath) {
    targetSample = targetSample?.subResults?.[idx];
  }

  return JSON.stringify(sanitizeForToolOutput(targetSample ?? match.sample), null, 2);
}
