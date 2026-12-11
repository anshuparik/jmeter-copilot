# Changelog

## 0.1.17

- Rewrote `README.md` across GitHub and the VS Code Marketplace extension page with clear Copilot vs. Local (`@JMeter`) guidance, Agent Skill + MCP instructions, and troubleshooting while keeping the demo video and payment QR/links.

## 0.1.16

- Added bundled `jmeter-copilot` Agent Skill (`contributes.chatSkills`) for modern Copilot harness discovery alongside `@JMeter` (`Local`).
- Added `get_jmeter_run_status` and `stop_jmeter_test` across both `vscode.lm` tools and the built-in `JMeter Copilot` MCP server.
- Surfaced fatal `NonGUIDriver` / `0`-sample XML load errors cleanly across UI, `@JMeter`, and tools.
- Hardened the local MCP server (dynamic version, `instructions` on `initialize`, `Host`/`Origin` and `Mcp-Session-Id` validation, `1 MB` payload guard).
- Added `jmeter.jmeterPath` fallback and async `detectVersion` in `JMeterLocator`.
- Added automated `npm test` suite and updated `README.md`.

## 0.1.3

- Fixed extension icon not displaying.
- Fixed JMeter HTTP headers not being captured in results.
- Reworked run/stop/clear buttons in the Test Plans view.
- Added recent runs history with delete support.
- Results are preserved and re-displayed after a window reload.

## 0.1.2

- Bug fixes and improvements to test plan discovery.
- Improved error messages when JMeter is not found.

## 0.1.1

- Initial release of JMeter Copilot.
- Run JMeter test plans from the sidebar or VS Code Chat.
- Inspect results, failures, and sample details with Copilot chat tools.
- Auto-discovery of `.jmx` files in the workspace.
