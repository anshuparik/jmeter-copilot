import { JMeterRunner } from '../jmeter/runner';
import { RecentRunsStore } from '../model/recentRuns';
import { RunStore } from '../model/runStore';
import { RunController } from '../runController';

export async function getJmeterRunStatusAsync(
  runStore: RunStore,
  runController?: RunController,
  recentRunsStore?: RecentRunsStore
): Promise<string> {
  const lines: string[] = [];

  if (runController) {
    const state = runController.currentState;
    lines.push(`Status: ${state.status}`);
    if (state.currentPlan) {
      lines.push(`Current Plan: ${state.currentPlan}`);
    }
    if (state.summary) {
      lines.push(
        `Live/Last Summary: ${state.summary.passed}/${state.summary.total} passed (${state.summary.failed} failed)`
      );
    } else if (typeof state.sampleCount === 'number' && state.status === 'running') {
      lines.push(`Samples Recorded: ${state.sampleCount}`);
    }
  } else {
    lines.push('Status: idle');
  }

  const latestInMemory = runStore.latest();
  if (latestInMemory) {
    lines.push(
      `Latest Run: ${latestInMemory.id} | Plan: ${latestInMemory.jmxPath} | Summary: ${latestInMemory.summary.passed}/${latestInMemory.summary.total} passed (${latestInMemory.summary.failed} failed)`
    );
    return lines.join('\n');
  }

  if (recentRunsStore) {
    const recent = await recentRunsStore.list();
    if (recent.length > 0) {
      const top = recent[0];
      lines.push(
        `Latest Saved Run: ${top.id} | Plan: ${top.jmxPath} | Summary: ${top.passed}/${top.total} passed (${top.failed} failed)`
      );
      return lines.join('\n');
    }
  }

  lines.push('No completed JMeter runs recorded yet.');
  return lines.join('\n');
}

export function stopJmeterTest(runner: JMeterRunner, runController?: RunController): string {
  const wasRunning = runController?.currentState.status === 'running';
  const plan = runController?.currentState.currentPlan;
  if (runController) {
    runController.stop();
  } else {
    runner.stop();
  }
  if (wasRunning) {
    return plan ? `Stopped running JMeter test: ${plan}` : 'Stopped running JMeter test.';
  }
  return 'Stop requested (no active JMeter test was tracked as running).';
}
