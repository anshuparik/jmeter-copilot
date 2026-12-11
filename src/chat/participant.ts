import * as fs from 'fs';
import * as vscode from 'vscode';
import { RunController } from '../runController';
import { JMeterRunner } from '../jmeter/runner';
import { RunStore } from '../model/runStore';
import { RecentRunsStore } from '../model/recentRuns';
import { formatFailuresFromRunAsync } from '../tools/getJmeterFailures';
import { getJmeterSampleDetailAsync } from '../tools/getJmeterSampleDetail';
import { resolveRunWithFallback } from '../tools/resolveRun';
import { listJmeterTests } from '../tools/listJmeterTests';
import { resolveToolPlanPath } from '../tools/runJmeterTest';
import { resolveJmxTarget } from '../util/jmxResolver';
import { TestRun } from '../model/types';

function extractJmxHint(text: string): string | undefined {
  return text.match(/((?:[A-Za-z]:)?[A-Za-z0-9_./\\-]+\.jmx)/i)?.[1];
}

interface JmxEditPatch {
  oldText: string;
  newText: string;
}

function parseJsonEdits(responseText: string): JmxEditPatch[] {
  const match = responseText.match(/```json-edits\s*([\s\S]*?)```/i) ?? responseText.match(/```json\s*([\s\S]*?"edits"[\s\S]*?)```/i);
  if (!match) return [];
  try {
    const parsed = JSON.parse(match[1].trim());
    if (!Array.isArray(parsed?.edits)) return [];
    return parsed.edits.filter(
      (e: any): e is JmxEditPatch =>
        typeof e?.oldText === 'string' &&
        typeof e?.newText === 'string' &&
        e.oldText.length > 0 &&
        e.oldText !== e.newText
    );
  } catch {
    return [];
  }
}

async function applyJmxPatches(
  jmxPath: string,
  patches: JmxEditPatch[]
): Promise<{ applied: number; failedTargets: string[]; error?: string }> {
  if (!patches.length || !fs.existsSync(jmxPath)) {
    return { applied: 0, failedTargets: [] };
  }

  const uri = vscode.Uri.file(jmxPath);
  const doc = await vscode.workspace.openTextDocument(uri);
  let text = doc.getText();
  let applied = 0;
  const failedTargets: string[] = [];

  for (const patch of patches) {
    const idx = text.indexOf(patch.oldText);
    if (idx >= 0) {
      text = text.slice(0, idx) + patch.newText + text.slice(idx + patch.oldText.length);
      applied++;
    } else {
      failedTargets.push(patch.oldText.slice(0, 80));
    }
  }

  if (applied === 0) {
    return { applied: 0, failedTargets };
  }

  const fullRange = new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length));
  const edit = new vscode.WorkspaceEdit();
  edit.replace(uri, fullRange, text);
  const ok = await vscode.workspace.applyEdit(edit);
  if (!ok) {
    return { applied: 0, failedTargets, error: 'VS Code rejected workspace edit.' };
  }
  await doc.save();
  return { applied, failedTargets };
}

function readJmxLines(jmxPath: string, startLine = 1, endLine = 250): string {
  if (!fs.existsSync(jmxPath)) {
    return `File not found: ${jmxPath}`;
  }
  const lines = fs.readFileSync(jmxPath, 'utf8').split(/\r?\n/);
  const start = Math.max(1, startLine);
  const end = Math.min(lines.length, Math.max(start, endLine));
  const numbered = lines.slice(start - 1, end).map((line, i) => `${start + i}: ${line}`);
  return `Lines ${start}-${end} of ${lines.length} (${jmxPath}):\n${numbered.join('\n')}`;
}

export class JMeterChatParticipant {
  constructor(
    private readonly runController?: RunController,
    private readonly runStore?: RunStore,
    private readonly recentRunsStore?: RecentRunsStore,
    private readonly runner?: JMeterRunner
  ) {}

  public register(context: vscode.ExtensionContext): void {
    const participant = vscode.chat.createChatParticipant('jmeter.participant', async (request, _context, stream, token) => {
      const text = request.prompt ?? '';
      const lower = text.toLowerCase();
      const command = request.command;
      const jmxHint = extractJmxHint(text);

      if (command === 'failures' || text.includes('/failures') || (!command && /\bfail(ure|ed|s)?\b/.test(lower) && !/\bfix\b/.test(lower))) {
        if (!this.runStore) {
          stream.markdown('No run store configured.');
          return;
        }
        stream.progress('Loading JMeter run failures...');
        const run = await resolveRunWithFallback(this.runStore, undefined, this.recentRunsStore, this.runner, jmxHint);
        if (!run) {
          stream.markdown('No JMeter run available. Run a test plan first with `/run`.');
          return;
        }
        const failuresReport = await formatFailuresFromRunAsync(run);
        stream.markdown(`### 🔍 JMeter Failure Details (\`${run.jmxPath}\`)\n\n\`\`\`text\n${failuresReport}\n\`\`\`\n\n`);
        if (fs.existsSync(run.jmxPath)) {
          stream.button({
            command: 'jmeter.runTestPlan',
            title: '▶ Re-run Test Plan',
            arguments: [vscode.Uri.file(run.jmxPath)]
          });
        }
        return;
      }

      if (command === 'fix' || text.includes('/fix') || (!command && /\bfix\b/.test(lower))) {
        if (!this.runStore) {
          stream.markdown('No run store configured.');
          return;
        }
        await this.handleFixCommand(request, stream, token, text, jmxHint);
        return;
      }

      if (command === 'run' || text.includes('/run') || /^\s*run\b/i.test(text)) {
        let targetUri: vscode.Uri | undefined;

        if (jmxHint) {
          const resolved = await resolveToolPlanPath(jmxHint);
          if (resolved.path) {
            targetUri = vscode.Uri.file(resolved.path);
          }
        }

        if (!targetUri) {
          targetUri = await resolveJmxTarget();
        }

        if (!targetUri) {
          stream.markdown('❌ No JMeter test plan found to run.');
          return;
        }

        stream.markdown(`🚀 Starting execution of **${targetUri.fsPath}**...\n\n`);
        if (this.runController) {
          const progressSub = this.runController.onDidUpdateSamples((ev) => {
            stream.progress(`Running JMeter... ${ev.total} samples (${ev.failed} failed)`);
          });
          const cancelSub = token.onCancellationRequested(() => {
            this.runController?.stop();
          });
          try {
            const run = await this.runController.start(targetUri.fsPath);
            if (run.summary.total === 0) {
              stream.markdown(
                `⚠️ **Run Finished with 0 Samples** for \`${run.jmxPath}\`.\n\nNo sampler results were recorded (check that at least one Thread Group/sampler is enabled, or check the **JMeter Copilot** Output channel).`
              );
            } else {
              const statusIcon = run.summary.failed > 0 ? '❌' : '✅';
              stream.markdown(
                `${statusIcon} **Run Completed!**\n\n- **Total Samples**: ${run.summary.total}\n- **Passed**: ${run.summary.passed}\n- **Failed**: ${run.summary.failed}\n\nUse \`/failures\` or \`/fix\` to inspect or fix errors.`
              );
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            stream.markdown(`❌ **Run failed:** ${msg}\n\nCheck the **JMeter Copilot** Output channel or run \`/fix\` to repair the test plan.`);
          } finally {
            progressSub.dispose();
            cancelSub.dispose();
          }
        } else {
          stream.markdown(`Configured plan: \`${targetUri.fsPath}\`.`);
        }
        return;
      }

      if (/\b(list|tests|plans|jmx)\b/.test(lower) && !text.trim().includes('?')) {
        const tests = await listJmeterTests();
        if (tests.length === 0) {
          stream.markdown('No `.jmx` test plans found in the workspace.');
        } else {
          stream.markdown(`### 📋 Discovered JMeter Test Plans\n\n${tests.map((t) => `- \`${t}\``).join('\n')}`);
        }
        return;
      }

      if (text.trim() && request.model) {
        try {
          const tests = await listJmeterTests();
          const latestRun = this.runStore
            ? await resolveRunWithFallback(this.runStore, undefined, this.recentRunsStore, this.runner, jmxHint)
            : undefined;
          const runContext = latestRun
            ? `Latest run (${latestRun.jmxPath}): ${latestRun.summary.passed}/${latestRun.summary.total} passed, ${latestRun.summary.failed} failed.`
            : 'No recent JMeter run found.';
          const prompt = [
            'You are JMeter Copilot assistant in VS Code.',
            `Discovered JMX plans: ${tests.length ? tests.join(', ') : 'none'}`,
            runContext,
            'Answer the user question concisely. Mention @JMeter commands (/run, /failures, /fix) when relevant.',
            `User: ${text.trim()}`
          ].join('\n');
          const response = await request.model.sendRequest([vscode.LanguageModelChatMessage.User(prompt)], {}, token);
          for await (const chunk of response.text) {
            stream.markdown(chunk);
          }
          return;
        } catch {
          // Fall back to static assistance
        }
      }

      stream.markdown('### JMeter Copilot Assistance\n\nAvailable commands:\n- `/run [plan.jmx]` - Run a JMeter test plan\n- `/failures [plan.jmx]` - Show detailed list of failing samples\n- `/fix [plan.jmx]` - Analyze failures, apply JMX fixes, and re-run to verify\n\n*Tip: In Copilot **Agent** mode, you can also reference `#runJmeterTest`, `#getJmeterFailures`, `#getJmeterSampleDetail`, and `#listJmeterTests` directly.*');
    });

    context.subscriptions.push(participant);
  }

  private async handleFixCommand(
    request: vscode.ChatRequest,
    stream: vscode.ChatResponseStream,
    token: vscode.CancellationToken,
    text: string,
    jmxHint?: string
  ): Promise<void> {
    if (!this.runStore) return;

    stream.progress('Resolving latest JMeter run...');
    let currentRun: TestRun | undefined = await resolveRunWithFallback(
      this.runStore,
      undefined,
      this.recentRunsStore,
      this.runner,
      jmxHint
    );

    let startupLoadError: string | undefined;
    if ((!currentRun || currentRun.summary.total === 0) && this.runController) {
      const resolved = await resolveToolPlanPath(jmxHint ?? currentRun?.jmxPath);
      if (resolved.path) {
        stream.progress(`Running ${resolved.path} to capture failures...`);
        try {
          currentRun = await this.runWithProgress(resolved.path, stream, token, 'Running JMeter');
        } catch (err) {
          startupLoadError = err instanceof Error ? err.message : String(err);
          currentRun = {
            id: `err-${Date.now()}`,
            jmxPath: resolved.path,
            startedAt: Date.now(),
            summary: { total: 0, passed: 0, failed: 1, filePath: resolved.path },
            samples: []
          };
        }
      }
    }

    if (!currentRun) {
      stream.markdown('No recent run available to analyze for fixes. Run a test plan first with `/run [plan.jmx]`.');
      return;
    }

    if (currentRun.summary.failed === 0 && !startupLoadError) {
      if (currentRun.summary.total === 0) {
        stream.markdown(`⚠️ \`${currentRun.jmxPath}\` recorded 0 samples. Check that at least one Thread Group/sampler is enabled or inspect the JMX file.`);
        return;
      }
      stream.markdown(`✅ \`${currentRun.jmxPath}\` passed completely (${currentRun.summary.passed}/${currentRun.summary.total}). No fixes needed!`);
      return;
    }

    const initialSummary = { ...currentRun.summary };
    const initialFailures = startupLoadError
      ? `JMeter failed to load/run "${currentRun.jmxPath}":\n${startupLoadError}`
      : await formatFailuresFromRunAsync(currentRun);
    let totalEditsApplied = 0;
    let needsVerificationRun = false;
    let finalExplanation = '';

    if (request.model) {
      const agentResult = await this.runAgenticFixLoop(
        request.model,
        currentRun,
        initialFailures,
        text,
        stream,
        token
      );
      currentRun = agentResult.run;
      totalEditsApplied = agentResult.editsApplied;
      needsVerificationRun = agentResult.needsVerificationRun;
      finalExplanation = agentResult.explanation;
    }

    if (needsVerificationRun && this.runController && !token.isCancellationRequested && fs.existsSync(currentRun.jmxPath)) {
      try {
        currentRun = await this.runWithProgress(currentRun.jmxPath, stream, token, 'Verifying fix');
      } catch (err) {
        finalExplanation += `\n\n⚠️ Verification run failed: ${err instanceof Error ? err.message : String(err)}`;
      }
    }

    const finalSummary = currentRun.summary;
    const statusHeader = finalSummary.failed === 0
      ? '### ✅ JMeter Fix Verified'
      : totalEditsApplied > 0
        ? '### 🛠️ JMeter Fix Report'
        : '### 🔍 JMeter Failure Diagnosis';

    stream.markdown(`${statusHeader}\n\n`);
    if (fs.existsSync(currentRun.jmxPath)) {
      stream.markdown('**Plan:** ');
      stream.anchor(vscode.Uri.file(currentRun.jmxPath));
      stream.markdown('\n\n');
    }

    stream.markdown(
      `- **Initial Run:** ${initialSummary.passed}/${initialSummary.total} passed (${initialSummary.failed} failed)\n` +
      `- **Latest Run:** ${finalSummary.passed}/${finalSummary.total} passed (${finalSummary.failed} failed)\n` +
      `- **Edits Applied:** ${totalEditsApplied}\n\n`
    );

    if (finalExplanation.trim()) {
      stream.markdown(`${finalExplanation.trim()}\n\n`);
    } else {
      stream.markdown(`\`\`\`text\n${initialFailures}\n\`\`\`\n\n**Recommended Action Plan:**\n1. **401/403 Authentication**: Verify your HTTP Header Manager contains valid auth tokens or credentials.\n2. **Connection Refused / Host Errors**: Verify the target host/port in HTTP Request / HTTP Request Defaults is running and reachable.\n3. **Assertion Failures**: Review Response/Duration Assertions in the JMX test script for mismatched expectations.`);
    }

    if (finalSummary.failed > 0 && fs.existsSync(currentRun.jmxPath)) {
      stream.button({
        command: 'jmeter.runTestPlan',
        title: '▶ Re-run Test Plan',
        arguments: [vscode.Uri.file(currentRun.jmxPath)]
      });
    }
  }

  private async runWithProgress(
    jmxPath: string,
    stream: vscode.ChatResponseStream,
    token: vscode.CancellationToken,
    label: string
  ): Promise<TestRun> {
    if (!this.runController) {
      throw new Error('JMeter run controller is not available.');
    }
    const progressSub = this.runController.onDidUpdateSamples((ev) => {
      stream.progress(`${label}... ${ev.total} samples (${ev.failed} failed)`);
    });
    const cancelSub = token.onCancellationRequested(() => this.runController?.stop());
    try {
      return await this.runController.start(jmxPath);
    } finally {
      progressSub.dispose();
      cancelSub.dispose();
    }
  }

  private async runAgenticFixLoop(
    model: vscode.LanguageModelChat,
    initialRun: TestRun,
    initialFailures: string,
    userPrompt: string,
    stream: vscode.ChatResponseStream,
    token: vscode.CancellationToken
  ): Promise<{ run: TestRun; editsApplied: number; needsVerificationRun: boolean; explanation: string }> {
    let currentRun = initialRun;
    let editsApplied = 0;
    let needsVerificationRun = false;
    let explanation = '';

    const fixTools: vscode.LanguageModelChatTool[] = [
      {
        name: 'read_jmx',
        description: 'Read numbered lines of the JMX test plan file to inspect samplers, headers, variables, defaults, and assertions.',
        inputSchema: {
          type: 'object',
          properties: {
            startLine: { type: 'number', description: '1-based start line (default 1)' },
            endLine: { type: 'number', description: '1-based end line (default 250)' }
          }
        }
      },
      {
        name: 'get_failures',
        description: 'Get failed sample details, assertions, URLs, and response snippets from the latest JMeter run.',
        inputSchema: { type: 'object', properties: {} }
      },
      {
        name: 'get_sample_detail',
        description: 'Get full request/response headers, body, and assertions for a specific sampler label.',
        inputSchema: {
          type: 'object',
          properties: {
            label: { type: 'string', description: 'Sampler label to inspect' }
          },
          required: ['label']
        }
      },
      {
        name: 'edit_jmx',
        description: 'Apply exact search-and-replace edits to the JMX file on disk and save it.',
        inputSchema: {
          type: 'object',
          properties: {
            edits: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  oldText: { type: 'string', description: 'Exact verbatim substring from the JMX file' },
                  newText: { type: 'string', description: 'Replacement substring' }
                },
                required: ['oldText', 'newText']
              }
            }
          },
          required: ['edits']
        }
      },
      {
        name: 'run_jmeter',
        description: 'Run the JMX test plan with JMeter to verify fixes and get updated pass/fail counts.',
        inputSchema: { type: 'object', properties: {} }
      }
    ];

    const systemPrompt = [
      'You are an autonomous JMeter debugging & fixing agent inside VS Code.',
      `Target JMX file: "${currentRun.jmxPath}"`,
      `Current run summary: ${currentRun.summary.passed}/${currentRun.summary.total} passed, ${currentRun.summary.failed} failed.`,
      '',
      'Your goal: diagnose the failures and FIX the JMX script using the provided tools, then verify by calling run_jmeter.',
      'Workflow:',
      '1. Call read_jmx to inspect the JMX file (samplers, HTTP Request Defaults, headers, variables, assertions).',
      '2. Inspect specific failing samples with get_sample_detail if needed.',
      '3. If the failure is caused by something inside the JMX (wrong URL/domain/path, wrong HTTP method, wrong assertion expectation, missing/wrong headers, disabled required element, invalid XML/variable), call edit_jmx with exact verbatim substrings to fix it, then call run_jmeter to verify.',
      '4. If the failure is an external environment error that cannot be fixed in the JMX (e.g. target server on localhost:8080 is not running / Connection refused), do NOT make broken edits; explain clearly why it failed and what the user needs to start or configure.',
      '5. In your final response, summarize: root cause, exact changes made (if any), and verification run results.',
      '',
      'Initial failures:',
      initialFailures,
      userPrompt.trim() ? `\nUser request: ${userPrompt.trim()}` : ''
    ]
      .filter(Boolean)
      .join('\n');

    const messages: vscode.LanguageModelChatMessage[] = [
      vscode.LanguageModelChatMessage.User(systemPrompt)
    ];

    const MAX_STEPS = 8;
    try {
      for (let step = 0; step < MAX_STEPS; step++) {
        if (token.isCancellationRequested) break;
        stream.progress(step === 0 ? 'Inspecting JMX & failures with agent...' : `Agent fixing step ${step + 1}...`);

        const response = await model.sendRequest(messages, { tools: fixTools }, token);
        const assistantParts: Array<vscode.LanguageModelTextPart | vscode.LanguageModelToolCallPart> = [];
        const toolCalls: vscode.LanguageModelToolCallPart[] = [];
        let stepText = '';

        for await (const part of response.stream) {
          if (part instanceof vscode.LanguageModelTextPart || (typeof (part as any)?.value === 'string' && !('callId' in (part as any)))) {
            const val = (part as vscode.LanguageModelTextPart).value;
            stepText += val;
            assistantParts.push(new vscode.LanguageModelTextPart(val));
          } else if (part instanceof vscode.LanguageModelToolCallPart || ('callId' in (part as any) && 'name' in (part as any))) {
            const tc = part as vscode.LanguageModelToolCallPart;
            toolCalls.push(tc);
            assistantParts.push(tc);
          }
        }

        if (toolCalls.length === 0) {
          const fallbackPatches = parseJsonEdits(stepText);
          if (fallbackPatches.length > 0 && fs.existsSync(currentRun.jmxPath)) {
            const res = await applyJmxPatches(currentRun.jmxPath, fallbackPatches);
            if (res.applied > 0) {
              editsApplied += res.applied;
              needsVerificationRun = true;
            }
          }
          explanation = stepText.replace(/```json-edits[\s\S]*?```/gi, '').trim();
          break;
        }

        messages.push(vscode.LanguageModelChatMessage.Assistant(assistantParts));
        const toolResults: vscode.LanguageModelToolResultPart[] = [];

        for (const call of toolCalls) {
          const input = (call.input ?? {}) as Record<string, any>;
          let output = '';

          if (call.name === 'read_jmx') {
            stream.progress('Reading JMX file...');
            output = readJmxLines(
              currentRun.jmxPath,
              typeof input.startLine === 'number' ? input.startLine : 1,
              typeof input.endLine === 'number' ? input.endLine : 250
            );
          } else if (call.name === 'get_failures') {
            stream.progress('Inspecting failures...');
            output = await formatFailuresFromRunAsync(currentRun);
          } else if (call.name === 'get_sample_detail') {
            stream.progress(`Inspecting sample "${input.label ?? ''}"...`);
            output = this.runStore
              ? await getJmeterSampleDetailAsync(this.runStore, String(input.label ?? ''), currentRun.id, this.recentRunsStore, this.runner, currentRun.jmxPath)
              : 'Run store unavailable.';
          } else if (call.name === 'edit_jmx') {
            stream.progress('Editing JMX file...');
            const patches = Array.isArray(input.edits)
              ? input.edits.filter(
                  (e: any): e is JmxEditPatch =>
                    typeof e?.oldText === 'string' && typeof e?.newText === 'string' && e.oldText.length > 0
                )
              : [];
            const res = await applyJmxPatches(currentRun.jmxPath, patches);
            if (res.applied > 0) {
              editsApplied += res.applied;
              needsVerificationRun = true;
              output = `Applied ${res.applied} edit(s) to ${currentRun.jmxPath}.` +
                (res.failedTargets.length ? ` Could not match ${res.failedTargets.length} edit(s).` : '');
            } else {
              output = res.error
                ? `Edit failed: ${res.error}`
                : `No edits matched. Unmatched oldText snippet(s): ${res.failedTargets.join(' | ')}. Call read_jmx to check exact lines.`;
            }
          } else if (call.name === 'run_jmeter') {
            if (!this.runController) {
              output = 'JMeter run controller is not available.';
            } else {
              try {
                currentRun = await this.runWithProgress(currentRun.jmxPath, stream, token, 'Re-running JMeter');
                needsVerificationRun = false;
                const failPreview = currentRun.summary.failed > 0
                  ? `\n\nRemaining failures:\n${await formatFailuresFromRunAsync(currentRun)}`
                  : '';
                output = `Ran ${currentRun.jmxPath}: ${currentRun.summary.passed}/${currentRun.summary.total} passed, ${currentRun.summary.failed} failed.${failPreview}`;
              } catch (err) {
                output = `Run failed: ${err instanceof Error ? err.message : String(err)}`;
              }
            }
          } else {
            output = `Unknown tool: ${call.name}`;
          }

          toolResults.push(new vscode.LanguageModelToolResultPart(call.callId, [new vscode.LanguageModelTextPart(output)]));
        }

        messages.push(vscode.LanguageModelChatMessage.User(toolResults));
      }
    } catch {
      // Fallback if model provider does not support tools in sendRequest
      try {
        const jmxContent = fs.existsSync(currentRun.jmxPath) ? fs.readFileSync(currentRun.jmxPath, 'utf8') : '';
        const fallbackPrompt = [
          'You are a JMeter expert. Diagnose the failures and provide exact ```json-edits patches if fixable in the JMX.',
          'Failures:',
          initialFailures,
          jmxContent ? `\nJMX:\n\`\`\`xml\n${jmxContent.slice(0, 40000)}\n\`\`\`` : ''
        ].join('\n');
        const response = await model.sendRequest([vscode.LanguageModelChatMessage.User(fallbackPrompt)], {}, token);
        let fullText = '';
        for await (const chunk of response.text) {
          fullText += chunk;
        }
        const patches = parseJsonEdits(fullText);
        if (patches.length > 0 && fs.existsSync(currentRun.jmxPath)) {
          const res = await applyJmxPatches(currentRun.jmxPath, patches);
          if (res.applied > 0) {
            editsApplied += res.applied;
            needsVerificationRun = true;
          }
        }
        explanation = fullText.replace(/```json-edits[\s\S]*?```/gi, '').trim();
      } catch {
        // Handled by caller fallback
      }
    }

    return { run: currentRun, editsApplied, needsVerificationRun, explanation };
  }
}
