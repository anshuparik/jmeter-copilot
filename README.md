<p align="center">
  <img src="media/banner.png" alt="JMeter Copilot" width="100%" />
</p>

<h1 align="center">⚡ JMeter Copilot</h1>

A **Copilot-powered Apache JMeter assistant** for Visual Studio Code. Run JMeter test plans, inspect live and past results, review request/response details, and let Copilot **fix and verify your JMX scripts** — all from the Chat view, the sidebar, or the command palette.

![Version](https://img.shields.io/badge/version-0.1.16-blue) ![License](https://img.shields.io/badge/license-MIT-green) ![VS Code](https://img.shields.io/badge/VS%20Code-1.95%2B-007ACC)

---

## 🎬 Demo

<p align="center">
  <img src="media/demo.gif" alt="JMeter Copilot demo" width="75%" />
</p>

*See JMeter Copilot in action: run a plan, stream live results, and fix failures with Copilot.*

> 📺 **Full demo video:** [demo_original.mp4 (GitHub)](https://github.com/anshuparik/jmeter-copilot/releases/download/demo-assets/demo_original.mp4)

## ✨ What it does

- **Run JMeter test plans** — from the sidebar (Test Plans view), the explorer context menu, the command palette, Copilot Agent (MCP / Agent Skill), or `@JMeter /run` in Local Chat.
- **Auto-detect JMeter** — finds `jmeter`/`jmeter.bat` via settings, `JMETER_HOME`, `PATH`, and common install locations.
- **Live results & large-run support** — streams sample counts into the Results panel with incremental parsing, search/filtering, 500-item pagination, and on-demand sample hydration for long multi-minute runs.
- **Detailed inspection & clear errors** — for each sample: URL, method, status, elapsed/latency, request & response headers, request body, response body, and assertion results; surfaces JMeter XML/load errors (`NonGUIDriver`) clearly instead of showing empty `0`-sample success.
- **Recent Runs history** — every execution is recorded with the plan name, timestamp, and pass/fail summary; click any entry to reopen its results.
- **Copilot Agent Skill, MCP server & LM tools** — bundles the `jmeter-copilot` Agent Skill (`chatSkills`), exposes a built-in localhost Streamable HTTP MCP server (`JMeter Copilot`), and registers VS Code Language Model tools (`list_jmeter_tests`, `run_jmeter_test`, `get_jmeter_failures`, `get_jmeter_sample_detail`, `get_jmeter_run_status`, `stop_jmeter_test`).
- **Stop & Clear** — interrupt a running test (from the UI or `stop_jmeter_test`), or clear the results and history.

---

## 📦 Installation

### Option A — Install from the VS Code Marketplace (recommended)

1. Open the **Extensions** view (`Ctrl+Shift+X`).
2. Search for **"JMeter Copilot"**.
3. Click **Install**, then **reload** the window (`Ctrl+Shift+P` → `Developer: Reload Window`).

Or install from the command line:

```bash
code --install-extension anshupareek.jmeter-vscode-copilot
```

### Option B — Install from a VSIX file

1. Download `jmeter-vscode-copilot-<version>.vsix`.
2. In the Extensions view, click **⋮ → Install from VSIX…**.
3. Select the `.vsix` file, then reload the window.

### Option C — Build from source

```bash
git clone https://github.com/anshuparik/jmeter-copilot.git
cd jmeter-copilot
npm install
npm run vsix            # produces jmeter-vscode-copilot-<version>.vsix
code --install-extension jmeter-vscode-copilot-<version>.vsix
```

After installing, **reload the window** (`Ctrl+Shift+P` → `Developer: Reload Window`).

---

## 🚀 Getting Started

1. Make sure JMeter is installed (or configure it in settings).
2. Open a workspace that contains your `.jmx` test plans (or open a `.jmx` file).
3. In the **Activity Bar**, click the **⚡ JMeter** icon (sidebar).
4. Under **Test Plans**, click the ▶ play icon next to a plan — or right-click a `.jmx` file in the Explorer and choose **JMeter: Run Test**.
5. The **Results** panel opens in a side editor and streams results live.

> If JMeter isn't found automatically, set `jmeter.jmeterHome` or `jmeter.executablePath` in Settings (see below), then reload.

---

## 💬 Using Copilot Chat (Agent Skills, MCP & `@JMeter`)

JMeter Copilot works across **both** VS Code's modern **Copilot** harness (recommended — using Agent Skills + MCP per VS Code's customization model) and the legacy **Local** harness (`@JMeter` chat participant):

### Option 1 — Modern Copilot Harness (Agent Skill + MCP)

1. Open a **fresh (`+`) Chat** directly in **Copilot** mode.
   > **Tip:** Do **not** start a chat in `Local` and click *"Move to Copilot"* — VS Code's session migration drops extension MCP servers on the migrated session. Start a new `+` **Copilot** chat instead.
2. Ask naturally in plain English — the bundled **`jmeter-copilot` Agent Skill** guides Copilot to use the built-in **`JMeter Copilot` MCP server**:
   ```text
   Run CSVSample.jmx using the JMeter Copilot tools, inspect any failures, fix the JMX, and re-run to verify.
   ```
3. You do **not** need to configure any external MCP command or port manually — the extension starts a localhost, bearer-authenticated Streamable HTTP MCP server automatically.

### Option 2 — Local Harness (`@JMeter` Chat Participant)

In **Local** Chat, `@JMeter` slash commands remain supported:

```text
@JMeter /run PerformanceTestPlanMemoryThread.jmx
```

| Command | Description |
| --- | --- |
| `/run [plan.jmx]` | Run a JMeter test plan (optionally by name or open `.jmx` tab) |
| `/failures` | Show detailed list of failing samples from the latest run |
| `/fix` | Run/inspect failures, edit the `.jmx` with Copilot, and re-run to verify |

### Registered Tools (MCP & `vscode.lm`)

All six tools are available both via the built-in **`JMeter Copilot`** MCP server and via `vscode.lm.registerTool` (`#runJmeterTest`, `#getJmeterFailures`, `#getJmeterSampleDetail`, `#listJmeterTests`, `#getJmeterRunStatus`, `#stopJmeterTest`):

| Tool | Input | Returns |
| --- | --- | --- |
| `list_jmeter_tests` | — | All `.jmx` files discovered in the workspace or open tabs |
| `run_jmeter_test` | `planPath?`, `description?` | Run summary (`total` / `passed` / `failed`) + `runId` (updates Results UI) |
| `get_jmeter_failures` | `runId?`, `planPath?` | Detailed failures (assertions, URLs, HTTP codes, response snippets) |
| `get_jmeter_sample_detail` | `label`, `runId?`, `planPath?` | Full request/response headers, body, timing & assertions |
| `get_jmeter_run_status` | — | Current state (`idle`/`running`/`done`), live count & latest run summary |
| `stop_jmeter_test` | — | Stops the active JMeter test execution |

> **Troubleshooting:** Avoid keeping other JMeter extensions installed that register the conflicting command `jmeter.runTest`. If a JMeter tool isn't listed yet in a `Copilot` chat, ask Copilot to search its tools for `JMeter-Copilot` (rather than checking `extensions_manage`, which only lists Copilot CLI plugins).

---

## ⚙️ Settings

| Setting | Default | Description |
| --- | --- | --- |
| `jmeter.executablePath` | `""` | Absolute path to the JMeter executable (also checks `jmeter.jmeterPath` if set) |
| `jmeter.jmeterHome` | `""` | JMeter home directory (auto-detected if empty) |
| `jmeter.javaPath` | `""` | Java executable path |
| `jmeter.maxResponseBytes` | `100000` | Maximum response bytes kept per sample |
| `jmeter.captureResponseData` | `true` | Capture response/request headers, bodies & assertions |
| `jmeter.resultsDirectory` | `""` | Directory for run artifacts (defaults to `<workspace>/.jmeter-runs`) |
| `jmeter.extraProperties` | `{}` | Extra JMeter properties passed to the run |

> When empty, JMeter is located via (in order): `jmeter.executablePath` → `jmeter.jmeterHome` → `JMETER_HOME` env var → `PATH` → common install directories.

---

## 📚 Examples

### Run a plan from the sidebar

```
Test Plans
└── PerformanceTestPlanMemoryThread.jmx   ▶  (click play)
```

Results panel shows:

```
⚡ Running... 4 samples (1 failed)
```

then after completion:

```
✅ 3/4 passed · 1 failed
```

### Inspect failures and fix

```
@JMeter /failures
```

```
### 🔍 JMeter Failure Details

Sample: /kitchen-sink/http-methods/put
Status: 200 OK
Assertions:
  - Assertion (Response Assertion code): Test failed: code expected to contain /211/
```

Then edit the JMX assertion (`211` → `200`), re-run, and the failures tool reports *"No failing samples found."* — the fix is verified.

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
- **License:** MIT — see [LICENSE](LICENSE)

---

Built with ❤️ for Apache JMeter users who want performance testing inside VS Code with Copilot at their side.
