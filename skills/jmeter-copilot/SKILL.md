---
name: jmeter-copilot
description: Run, inspect, diagnose, stop, and fix Apache JMeter (.jmx) performance tests using the JMeter Copilot VS Code extension tools and MCP server. Always activate this skill whenever the user mentions JMeter, .jmx files, load or performance tests, @JMeter, /run, /failures, /fix, or asks to run or troubleshoot a test plan with the extension.
---

# JMeter Copilot Workflow

Use the **JMeter Copilot** extension's registered tools — never bypass them with raw `jmeter` / `jmeter.bat` shell commands unless no JMeter tools exist in the session or the user explicitly asks for CLI mode.

## Tool Discovery (Copilot Harness vs. Local Harness)

- **Do not call `extensions_manage` or `extensions_reload`** to check whether JMeter Copilot is installed. Those tools only inspect Copilot CLI plugins and will report *"No extensions discovered"* even when JMeter Copilot is running.
- In the **Copilot** harness, search deferred tools with `tool_search_tool` using `"JMeter-Copilot"` or `"jmeter"` to load the `JMeter-Copilot` MCP tools:
  - `list_jmeter_tests` — discover `.jmx` files in the workspace and open editor tabs
  - `run_jmeter_test` — run a `.jmx` plan via the extension (streams live Results UI and saves artifacts)
  - `get_jmeter_failures` — inspect failed samplers, HTTP status codes, assertions, and response snippets
  - `get_jmeter_sample_detail` — inspect request/response headers, body, URL, method, timing, and assertions for one sampler label
  - `get_jmeter_run_status` — check whether a test is currently running or idle and inspect the latest run summary
  - `stop_jmeter_test` — stop an active JMeter test execution
- In the **Local** harness, the equivalent tools (`run_jmeter_test`, `get_jmeter_failures`, `get_jmeter_sample_detail`, `list_jmeter_tests`, `get_jmeter_run_status`, `stop_jmeter_test` — or `#runJmeterTest`, `#getJmeterFailures`, `#getJmeterSampleDetail`, `#listJmeterTests`) are available directly.
- Note: If a chat was started in `Local` and migrated into `Copilot`, VS Code's session importer may drop extension MCP servers; if neither MCP tools nor extension tools appear, tell the user to open a **new (`+`) Copilot chat** directly.

## Standard Workflows

### 1. Run a test (`/run`)
1. Call `list_jmeter_tests` if `planPath` is ambiguous or omitted across multiple `.jmx` files.
2. Call `run_jmeter_test` with `planPath`.
3. Report the `Run ID`, total/passed/failed counts, or any JMeter XML/load error returned.

### 2. Inspect failures (`/failures`)
1. Call `get_jmeter_failures` (pass `runId` or `planPath` when known).
2. For deeper request/response headers or payloads on a failing sampler, call `get_jmeter_sample_detail` with `label` (and `runId` / `planPath`).

### 3. Fix & verify (`/fix`)
1. If there is no prior run (or the user wants a fresh check), run the plan with `run_jmeter_test` (unless the user only asked for static inspection).
2. Inspect failures via `get_jmeter_failures` and `get_jmeter_sample_detail` (or inspect the `.jmx` XML if JMeter reported a `NonGUIDriver` / `XmlPullParserException` load failure).
3. Make the smallest surgical edit to the `.jmx` file (assertions, host/port/protocol, CSV config, malformed XML tags, headers, parameters).
4. **Always re-run with `run_jmeter_test` and re-check with `get_jmeter_failures`** to verify the fix inside the extension Results UI.
