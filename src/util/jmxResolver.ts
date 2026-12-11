import * as fs from 'fs';
import * as vscode from 'vscode';
import { getOpenJmxPaths } from '../tools/listJmeterTests';

export async function resolveJmxTarget(uri?: vscode.Uri, currentPlanPath?: string): Promise<vscode.Uri | undefined> {
  if (uri?.fsPath) {
    return uri;
  }

  const active = vscode.window.activeTextEditor?.document.uri;
  if (active?.fsPath.toLowerCase().endsWith('.jmx')) {
    return active;
  }

  if (currentPlanPath && fs.existsSync(currentPlanPath)) {
    return vscode.Uri.file(currentPlanPath);
  }

  const workspaceFiles = await vscode.workspace.findFiles('**/*.jmx', '{node_modules,.git,.jmeter-runs,dist,out}/**');
  const allPaths = new Set<string>(workspaceFiles.map((file) => file.fsPath));
  for (const openPath of getOpenJmxPaths()) {
    allPaths.add(openPath);
  }
  const candidates = [...allPaths].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));

  if (candidates.length === 1) {
    return vscode.Uri.file(candidates[0]);
  }

  if (candidates.length > 1) {
    const picked = await vscode.window.showQuickPick(candidates, { placeHolder: 'Select a JMeter test plan' });
    return picked ? vscode.Uri.file(picked) : undefined;
  }

  const dialog = await vscode.window.showOpenDialog({ canSelectMany: false, filters: { 'JMeter test plans': ['jmx'] } });
  return dialog?.[0];
}
