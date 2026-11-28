import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { RunController } from '../runController';
import { JMeterRunner } from '../jmeter/runner';
import { getOpenJmxPaths, listJmeterTests } from './listJmeterTests';

export async function resolveToolPlanPath(planPath?: string): Promise<{ path?: string; error?: string }> {
  const cleaned = planPath?.trim().replace(/^["']|["']$/g, '');
  if (cleaned) {
    if (path.isAbsolute(cleaned) && fs.existsSync(cleaned)) {
      return { path: cleaned };
    }

    const folders = vscode.workspace.workspaceFolders ?? [];
    for (const folder of folders) {
      const candidate = path.resolve(folder.uri.fsPath, cleaned);
      if (fs.existsSync(candidate)) {
        return { path: candidate };
      }
    }

    const normCleaned = cleaned.replace(/\\/g, '/').toLowerCase();
    const baseName = path.basename(cleaned);
    const openMatch = getOpenJmxPaths().find(
      (p) => p.replace(/\\/g, '/').toLowerCase().endsWith(normCleaned) || path.basename(p).toLowerCase() === baseName.toLowerCase()
    );
    if (openMatch) {
      return { path: openMatch };
    }

    const matches = await vscode.workspace.findFiles(`**/${baseName}`, '{node_modules,.git,.jmeter-runs,dist,out}/**');
    const exactSuffix = matches.find((uri) =>
      uri.fsPath.replace(/\\/g, '/').toLowerCase().endsWith(normCleaned)
    );
    if (exactSuffix) {
      return { path: exactSuffix.fsPath };
    }
    if (matches.length === 1) {
      return { path: matches[0].fsPath };
    }
    if (matches.length > 1) {
      return {
        error: `Multiple JMX files matched "${cleaned}":\n${matches.map((m) => m.fsPath).join('\n')}`
      };
    }
    return { error: `JMX file not found: "${cleaned}".` };
  }

  const active = vscode.window.activeTextEditor?.document.uri;
  if (active?.fsPath.toLowerCase().endsWith('.jmx') && fs.existsSync(active.fsPath)) {
    return { path: active.fsPath };
  }

  const tests = await listJmeterTests();
  if (tests.length === 1) {
    return { path: tests[0] };
  }
  if (tests.length > 1) {
    return {
      error: `Multiple JMX files found in workspace. Please specify planPath:\n${tests.join('\n')}`
    };
  }
  return { error: 'No JMeter (.jmx) test plans found in the workspace.' };
}

export async function runJmeterTest(controllerOrRunner: RunController | JMeterRunner, planPath: string): Promise<string> {
  const run = 'start' in controllerOrRunner ? await controllerOrRunner.start(planPath) : await controllerOrRunner.run(planPath);
  const base = `Ran ${run.jmxPath} with ${run.summary.total} samples (${run.summary.passed} passed, ${run.summary.failed} failed). Run ID: ${run.id}`;
  if (run.summary.failed > 0) {
    return `${base}. Use get_jmeter_failures with runId "${run.id}" to inspect failures.`;
  }
  return base;
}
