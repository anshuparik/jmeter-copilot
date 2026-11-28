import * as fs from 'fs';
import * as path from 'path';
import { RunStore } from '../model/runStore';
import { RecentRunsStore } from '../model/recentRuns';
import { JMeterRunner } from '../jmeter/runner';
import { TestRun } from '../model/types';

function matchesJmxHint(jmxPath: string, hint?: string): boolean {
  if (!hint) return true;
  const normPath = jmxPath.replace(/\\/g, '/').toLowerCase();
  const normHint = hint.trim().replace(/^["']|["']$/g, '').replace(/\\/g, '/').toLowerCase();
  if (!normHint) return true;
  if (normPath === normHint) return true;
  return path.basename(normPath) === path.basename(normHint);
}

function findJtlInResultsDir(resultsDir: string, jmxHint?: string): string | undefined {
  if (!fs.existsSync(resultsDir)) {
    return undefined;
  }

  if (jmxHint) {
    const base = path.basename(jmxHint.trim().replace(/^["']|["']$/g, ''), '.jmx');
    const candidate = path.join(resultsDir, `${base}.jtl`);
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  const entries = fs
    .readdirSync(resultsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.jtl'))
    .map((entry) => {
      const fullPath = path.join(resultsDir, entry.name);
      return { fullPath, mtimeMs: fs.statSync(fullPath).mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);

  return entries[0]?.fullPath;
}

export async function resolveRunWithFallback(
  runStore: RunStore,
  runId?: string,
  recentRunsStore?: RecentRunsStore,
  runner?: JMeterRunner,
  jmxHint?: string
): Promise<TestRun | undefined> {
  if (runId) {
    const byId = runStore.getRun(runId);
    if (byId) return byId;
  } else if (jmxHint) {
    const byHint = runStore.list().find((item) => matchesJmxHint(item.jmxPath, jmxHint));
    if (byHint) return byHint;
  } else {
    const latest = runStore.latest();
    if (latest) return latest;
  }

  if (recentRunsStore && runner) {
    const recent = await recentRunsStore.list();
    const entry = runId
      ? recent.find((item) => item.id === runId)
      : jmxHint
        ? recent.find((item) => matchesJmxHint(item.jmxPath, jmxHint))
        : recent[0];

    if (entry?.jtlPath && fs.existsSync(entry.jtlPath)) {
      const samples = await runner.parseSampleFile(entry.jtlPath);
      const loaded: TestRun = {
        id: entry.id,
        jmxPath: entry.jmxPath,
        startedAt: entry.lastRunAt,
        completedAt: entry.lastRunAt,
        summary: {
          total: samples.length,
          passed: samples.filter((s) => s.success !== false).length,
          failed: samples.filter((s) => s.success === false).length,
          filePath: entry.jmxPath
        },
        samples,
        jtlPath: entry.jtlPath
      };
      runStore.add(loaded);
      return loaded;
    }
  }

  if (runner && !runId) {
    const resultsDir = runner.getResultsDir();
    const jtlPath = findJtlInResultsDir(resultsDir, jmxHint);
    if (jtlPath) {
      const samples = await runner.parseSampleFile(jtlPath);
      const inferredJmx = jmxHint && fs.existsSync(jmxHint) ? jmxHint : path.basename(jtlPath, '.jtl') + '.jmx';
      const stats = fs.statSync(jtlPath);
      const loaded: TestRun = {
        id: `jtl-${Math.floor(stats.mtimeMs)}`,
        jmxPath: inferredJmx,
        startedAt: stats.mtimeMs,
        completedAt: stats.mtimeMs,
        summary: {
          total: samples.length,
          passed: samples.filter((s) => s.success !== false).length,
          failed: samples.filter((s) => s.success === false).length,
          filePath: inferredJmx
        },
        samples,
        jtlPath
      };
      runStore.add(loaded);
      return loaded;
    }
  }

  return undefined;
}
