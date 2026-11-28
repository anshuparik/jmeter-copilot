import * as fs from 'fs';
import * as vscode from 'vscode';

export function getOpenJmxPaths(): string[] {
  const found = new Set<string>();
  const activePath = vscode.window.activeTextEditor?.document.uri.fsPath;
  if (activePath && activePath.toLowerCase().endsWith('.jmx') && fs.existsSync(activePath)) {
    found.add(activePath);
  }
  for (const doc of vscode.workspace.textDocuments ?? []) {
    const p = doc.uri.fsPath;
    if (p && p.toLowerCase().endsWith('.jmx') && fs.existsSync(p)) {
      found.add(p);
    }
  }
  for (const group of vscode.window.tabGroups?.all ?? []) {
    for (const tab of group.tabs) {
      const uri = (tab.input as { uri?: vscode.Uri } | undefined)?.uri;
      const p = uri?.fsPath;
      if (p && p.toLowerCase().endsWith('.jmx') && fs.existsSync(p)) {
        found.add(p);
      }
    }
  }
  return [...found];
}

export async function listJmeterTests(): Promise<string[]> {
  const files = await vscode.workspace.findFiles('**/*.jmx', '{node_modules,.git,.jmeter-runs,dist,out}/**');
  const paths = new Set<string>(files.map((file) => file.fsPath));
  for (const openPath of getOpenJmxPaths()) {
    paths.add(openPath);
  }
  return [...paths].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
}
