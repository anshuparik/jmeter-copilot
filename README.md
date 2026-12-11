<p align="center">
  <img src="media/banner.png" alt="JMeter Copilot" width="100%" />
</p>

<h1 align="center">⚡ JMeter Copilot</h1>

A **Copilot-powered Apache JMeter assistant** for Visual Studio Code. Run `.jmx` test plans, stream live results (even across large multi-minute runs), inspect request/response details and XML load errors, and let Copilot **fix and verify your JMX scripts** from VS Code Chat, the sidebar, or the Command Palette.

![Version](https://img.shields.io/badge/version-0.1.17-blue) ![License](https://img.shields.io/badge/license-MIT-green) ![VS Code](https://img.shields.io/badge/VS%20Code-1.95%2B-007ACC)

---

## 🎬 Demo

<p align="center">
  <img src="media/demo.gif" alt="JMeter Copilot demo" width="75%" />
</p>

*See JMeter Copilot in action: run a plan, stream live results, and fix failures with Copilot.*

> 📺 **Full demo video:** [demo_original.mp4 (GitHub)](https://github.com/anshuparik/jmeter-copilot/releases/download/demo-assets/demo_original.mp4)

---

## ✨ Features

- **Copilot Agent Skill & Built-in MCP Server** — bundles the `jmeter-copilot` Agent Skill (`contributes.chatSkills`) and automatically runs a localhost Streamable HTTP MCP server (`JMeter Copilot`) for VS Code's modern **Copilot** harness.
- **VS Code Language Model Tools & `@JMeter`** — registers `vscode.lm` tools (`#runJmeterTest`, `#getJmeterFailures`, `#getJmeterSampleDetail`, `#listJmeterTests`, `#getJmeterRunStatus`, `#stopJmeterTest`) plus `@JMeter` (`/run`, `/failures`, `/fix`) for **Local** Chat.
- **Run from Anywhere** — launch `.jmx` plans from the sidebar (**Test Plans** view), Explorer context menu, Command Palette, or Copilot Chat.
- **Large-Run Streaming & Pagination** — incremental JTL counting above `5 MB`, live sample streaming, search/filtering, 500-item pagination, and on-demand sample hydration in the Results panel.
- **Full Request/Response & Error Diagnostics** — inspect URLs, HTTP methods, status codes, elapsed/latency, request & response headers, request/response bodies, assertions, and JMeter `NonGUIDriver` XML/load errors cleanly.
- **Auto-Detect JMeter & Recent Runs** — resolves JMeter via settings, `JMETER_HOME`, `PATH`, or standard install folders, and saves recent run history so you can reopen past results anytime.
- **Live Control** — check active run progress (`get_jmeter_run_status`) or interrupt running tests (`stop_jmeter_test` or the UI Stop button).

---

## 💬 Copilot Mode vs. Local Mode (`@JMeter`)

VS Code supports two chat harnesses, and how you invoke JMeter Copilot determines which mode stays active:

### 1. Modern Copilot Mode (Recommended — Agent Skill + MCP)

Use **plain natural language** inside a **fresh (`+`) Chat** opened directly in **Copilot** mode — **do not type `@JMeter`**:

```text
Run CSVSample.jmx using JMeter Copilot, inspect any failures, fix the JMX, and re-run to verify.
```

- **Why not type `@JMeter` in Copilot mode?** `@JMeter` is a VS Code Chat Participant (`contributes.chatParticipants`), which VS Code only runs inside the legacy **`Local`** harness. Typing `@JMeter /run` or `@JMeter /failures` automatically moves your chat from **Copilot** into **Local** mode.
- **Why not click "Move to Copilot" from a `Local` chat?** VS Code's `Local` → `Copilot` session migration drops extension MCP servers on the migrated session. Always click **`+` (New Chat)** directly in **Copilot** mode instead.
- **Zero manual MCP setup:** The extension automatically starts a bearer-authenticated localhost MCP server (`JMeter Copilot`) and attaches the `jmeter-copilot` Agent Skill.

### 2. Local Mode (`@JMeter` Chat Participant)

When you intentionally use **Local** Chat, `@JMeter` slash commands remain supported:

```text
@JMeter /run PerformanceTestPlanMemoryThread.jmx
```

| Command | Description |
| --- | --- |
| `/run [plan.jmx]` | Run a JMeter test plan (by path, filename, or open `.jmx` tab) |
| `/failures` | Show detailed list of failing samples from the latest run |
| `/fix` | Run/inspect failures, edit the `.jmx` with Copilot, and re-run to verify |

---

## 🛠️ Registered Tools (MCP & `vscode.lm`)

All six tools work seamlessly in **Copilot** (via the built-in `JMeter Copilot` MCP server) and **Local** (via `vscode.lm.registerTool`):

| Tool | Reference (`Local`) | Input | Returns |
| --- | --- | --- | --- |
| `list_jmeter_tests` | `#listJmeterTests` | — | Discovered `.jmx` files in the workspace or open tabs |
| `run_jmeter_test` | `#runJmeterTest` | `planPath?`, `description?` | Summary (`total` / `passed` / `failed`), `runId`, or load error (updates Results UI) |
| `get_jmeter_failures` | `#getJmeterFailures` | `runId?`, `planPath?` | Failing samplers, assertions, HTTP status codes & response snippets |
| `get_jmeter_sample_detail` | `#getJmeterSampleDetail` | `label`, `runId?`, `planPath?` | Full request/response headers, body, timing & assertion results |
| `get_jmeter_run_status` | `#getJmeterRunStatus` | — | Active status (`idle` / `running` / `done`), sample count & latest run summary |
| `stop_jmeter_test` | `#stopJmeterTest` | — | Stops the active JMeter test execution |

---

## 📦 Installation

### Option A — VS Code Marketplace (recommended)

1. Open **Extensions** (`Ctrl+Shift+X`).
2. Search for **"JMeter Copilot"** (`anshupareek.jmeter-vscode-copilot`).
3. Click **Install**, then reload the window (`Ctrl+Shift+P` → `Developer: Reload Window`).

Or install via CLI:

```bash
code --install-extension anshupareek.jmeter-vscode-copilot
```

### Option B — VSIX File

1. Download `jmeter-vscode-copilot-<version>.vsix`.
2. In Extensions, click **⋮ → Install from VSIX…**.
3. Select the `.vsix` file, then reload the window.

### Option C — Build from Source

```bash
git clone https://github.com/anshuparik/jmeter-copilot.git
cd jmeter-copilot
npm install
npm test
npm run vsix            # produces jmeter-vscode-copilot-<version>.vsix
code --install-extension jmeter-vscode-copilot-<version>.vsix --force
```

---

## 🚀 Getting Started

1. Make sure Apache JMeter is installed (or configure its path in Settings).
2. Open a workspace containing `.jmx` files (or open a `.jmx` file directly).
3. Open the **⚡ JMeter** sidebar in the Activity Bar.
4. Click **▶** next to a plan under **Test Plans** (or right-click a `.jmx` in Explorer → **JMeter: Run Test**).
5. Watch live sample counts stream into the **Results** panel, then click any sample to inspect headers, payloads, and assertions.

---

## ⚙️ Settings

| Setting | Default | Description |
| --- | --- | --- |
| `jmeter.executablePath` | `""` | Absolute path to `jmeter` / `jmeter.bat` (also checks `jmeter.jmeterPath` if set) |
| `jmeter.jmeterHome` | `""` | JMeter home directory (auto-detected if empty) |
| `jmeter.javaPath` | `""` | Java executable path |
| `jmeter.maxResponseBytes` | `100000` | Maximum response bytes kept per sample |
| `jmeter.captureResponseData` | `true` | Capture request/response headers, bodies & assertions |
| `jmeter.resultsDirectory` | `""` | Directory for `.jtl` run artifacts (defaults to `<workspace>/.jmeter-runs`) |
| `jmeter.extraProperties` | `{}` | Extra JMeter `-J` properties passed to the run |

> Resolution order when empty: `jmeter.executablePath` (`jmeter.jmeterPath`) → `jmeter.jmeterHome` → `JMETER_HOME` env var → `PATH` → common install folders.

---

## 📚 Examples

### Copilot Mode (stays in Copilot, uses Agent Skill + MCP)

```text
Run PerformanceTestPlanMemoryThread.jmx with JMeter Copilot, check the failures, fix broken assertions or XML errors, and re-run to verify.
```

### Local Mode (`@JMeter`)

```text
@JMeter /failures
```

```text
### 🔍 JMeter Failure Details

Sample: /kitchen-sink/http-methods/put
Status: 200 OK
Assertions:
  - Assertion (Response Assertion code): Test failed: code expected to contain /211/
```

---

## 🔧 Troubleshooting

- **"No extensions discovered" when asking Copilot to check extensions:** Copilot CLI's built-in `extensions_manage` / `extensions_reload` tools only check Copilot CLI plugins, never VS Code extensions. Ask Copilot to search/use `JMeter-Copilot` tools instead (bundled automatically via our `jmeter-copilot` Agent Skill).
- **Moved a chat from `Local` to `Copilot` and tools vanished:** Open a **new (`+`) Chat** directly in **Copilot** mode instead of migrating a `Local` chat.
- **Conflicting JMeter extensions:** Uninstall any other JMeter extension that registers `jmeter.runTest` (such as `emanuelrico.jmeter-vscode-visualizer`) to avoid command registration errors in the Extension Host.

---

## ☕ Support the project

If JMeter Copilot saves you time, a small tip would make my day! ❤️

- **Donate via PayPal** (international, cards/PayPal): [paypal.me/parik.arvind](https://paypal.me/parik.arvind) or send to `parik.arvind@gmail.com`
- **UPI (India)** — scan the QR or pay to `7738543800@yescred`:

<p align="center">
  <a href="upi://pay?pa=7738543800@yescred&pn=Anshupareek%20JMeter%20Copilot&cu=INR">
    <img src="media/upi-qr.png" alt="UPI: 7738543800@yescred" width="200" />
  </a>
</p>

> Every contribution (no matter how small) motivates me to keep improving the extension. Thank you! 🙏

---

## 🔗 Links

- **Source & issues:** [github.com/anshuparik/jmeter-copilot](https://github.com/anshuparik/jmeter-copilot)
- **VS Code Marketplace:** [JMeter Copilot](https://marketplace.visualstudio.com/items?itemName=anshupareek.jmeter-vscode-copilot)
- **License:** MIT — see [LICENSE](LICENSE)

---

Built with ❤️ for Apache JMeter users who want performance testing inside VS Code with Copilot at their side.
