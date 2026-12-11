import * as vscode from 'vscode';
import { JMeterRunner } from '../jmeter/runner';
import { RunController } from '../runController';
import { RunStore } from '../model/runStore';
import { RecentRunsStore } from '../model/recentRuns';
import { getJmeterFailuresAsync } from './getJmeterFailures';
import { getJmeterSampleDetailAsync } from './getJmeterSampleDetail';
import { listJmeterTests } from './listJmeterTests';
import { resolveToolPlanPath, runJmeterTest } from './runJmeterTest';
import { getJmeterRunStatusAsync, stopJmeterTest } from './runStatus';

function textResult(text: string): vscode.LanguageModelToolResult {
  return new vscode.LanguageModelToolResult([new vscode.LanguageModelTextPart(text)]);
}

export function registerTools(
  context: vscode.ExtensionContext,
  runner: JMeterRunner,
  runStore: RunStore,
  runController?: RunController,
  recentRunsStore?: RecentRunsStore
): void {
  if (!vscode.lm || typeof vscode.lm.registerTool !== 'function') {
    return;
  }

  const tools = [
    vscode.lm.registerTool<{ planPath?: string; description?: string }>('run_jmeter_test', {
      prepareInvocation(options) {
        const target = options.input?.planPath;
        return {
          invocationMessage: target ? `Running JMeter test plan: ${target}` : 'Running JMeter test plan...'
        };
      },
      async invoke(options, token) {
        const cancelSub = token.onCancellationRequested(() => {
          if (runController) {
            runController.stop();
          } else {
            runner.stop();
          }
        });
        try {
          const resolved = await resolveToolPlanPath(options.input?.planPath);
          if (!resolved.path) {
            return textResult(resolved.error || 'No JMeter test plan path provided.');
          }
          const message = await runJmeterTest(runController ?? runner, resolved.path);
          return textResult(message);
        } catch (err) {
          return textResult(`Failed to run JMeter test: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
          cancelSub.dispose();
        }
      }
    }),
    vscode.lm.registerTool<{ runId?: string; planPath?: string }>('get_jmeter_failures', {
      prepareInvocation(options) {
        const runId = options.input?.runId;
        const planPath = options.input?.planPath;
        return {
          invocationMessage: runId
            ? `Fetching JMeter failures for run ${runId}`
            : planPath
              ? `Fetching JMeter failures for ${planPath}`
              : 'Fetching latest JMeter failures'
        };
      },
      async invoke(options) {
        try {
          const text = await getJmeterFailuresAsync(
            runStore,
            options.input?.runId,
            recentRunsStore,
            runner,
            options.input?.planPath
          );
          return textResult(text);
        } catch (err) {
          return textResult(`Failed to get JMeter failures: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }),
    vscode.lm.registerTool<{ label?: string; runId?: string; planPath?: string }>('get_jmeter_sample_detail', {
      prepareInvocation(options) {
        const label = options.input?.label;
        return {
          invocationMessage: label ? `Inspecting JMeter sample: ${label}` : 'Inspecting JMeter sample detail'
        };
      },
      async invoke(options) {
        try {
          const label = options.input?.label ?? '';
          if (!label.trim()) {
            return textResult('Please provide a sampler label to inspect.');
          }
          const text = await getJmeterSampleDetailAsync(
            runStore,
            label,
            options.input?.runId,
            recentRunsStore,
            runner,
            options.input?.planPath
          );
          return textResult(text);
        } catch (err) {
          return textResult(`Failed to get JMeter sample detail: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }),
    vscode.lm.registerTool<Record<string, never>>('list_jmeter_tests', {
      prepareInvocation() {
        return {
          invocationMessage: 'Listing JMeter (.jmx) test plans in workspace'
        };
      },
      async invoke() {
        try {
          const tests = await listJmeterTests();
          return textResult(tests.length > 0 ? tests.join('\n') : 'No JMeter (.jmx) test plans found in the workspace.');
        } catch (err) {
          return textResult(`Failed to list JMeter tests: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }),
    vscode.lm.registerTool<Record<string, never>>('get_jmeter_run_status', {
      prepareInvocation() {
        return {
          invocationMessage: 'Checking JMeter run status'
        };
      },
      async invoke() {
        try {
          const text = await getJmeterRunStatusAsync(runStore, runController, recentRunsStore);
          return textResult(text);
        } catch (err) {
          return textResult(`Failed to get JMeter run status: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }),
    vscode.lm.registerTool<Record<string, never>>('stop_jmeter_test', {
      prepareInvocation() {
        return {
          invocationMessage: 'Stopping active JMeter test'
        };
      },
      async invoke() {
        try {
          const text = stopJmeterTest(runner, runController);
          return textResult(text);
        } catch (err) {
          return textResult(`Failed to stop JMeter test: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    })
  ];

  context.subscriptions.push(...tools);
}
