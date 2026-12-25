#!/usr/bin/env node
/**
 * mcp-doctor — check that your MCP servers actually work.
 *
 *   mcp-doctor                      read ~/.config/opencode/opencode.jsonc
 *   mcp-doctor --url https://...    probe one remote server
 *   mcp-doctor --cmd "npx -y server" probe one stdio server
 *   mcp-doctor --json               machine-readable output
 */
import { readFileSync, existsSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { doctor, normalizeServer, serversFromConfig, serversFromList } from "../src/index.js"

// --- CLI shell: --help / --version -------------------------------------------
const HELP = "mcp-doctor — Health check for MCP servers.\n\nUSAGE\n  mcp-doctor                          read ~/.config/opencode/opencode.jsonc\n  mcp-doctor --url https://host/mcp   probe one remote server\n  mcp-doctor --cmd \"npx -y server\"    probe one stdio server\n  mcp-doctor --servers servers.json   probe every server listed in a file\n\nCOMMANDS / OPTIONS\n  --config <path>  config file to read\n  --servers <file> JSON file of servers to probe (name -> entry, or an array)\n  --url <url>      probe a single remote MCP server\n  --cmd <command>  probe a single stdio MCP server\n  --timeout <ms>   handshake timeout (default 15000)\n  --json           machine-readable output\n\nExit code 1 when at least one server is broken.\n\nMIT · https://github.com/rustemmustafingovua-byte"
const VERSION = "0.1.0"
if (process.argv.includes("--help") || process.argv.includes("-h")) {
  console.log(HELP)
  process.exit(0)
}
if (process.argv.includes("--version") || process.argv.includes("-V")) {
  console.log(VERSION)
  process.exit(0)
}


const argv = process.argv.slice(2)
const arg = (name) => {
  const i = argv.indexOf(name)
  return i >= 0 ? argv[i + 1] : undefined
}

/** Config files are JSON with optional // comments and a possible BOM. */
function readJsonc(path) {
  const raw = readFileSync(path, "utf8").replace(/^\uFEFF/, "").replace(/^\s*\/\/.*$/gm, "")
  try {
    return JSON.parse(raw)
  } catch (err) {
    console.error(`invalid JSON in ${path}: ${err.message}`)
    process.exit(2)
  }
}

for (const flag of ["--config", "--servers", "--url", "--cmd", "--timeout"]) {
  const i = argv.indexOf(flag)
  if (i >= 0 && (argv[i + 1] === undefined || argv[i + 1].startsWith("--"))) {
    console.error(`${flag} needs a value`)
    process.exit(2)
  }
}
const cfgPath = arg("--config") || join(homedir(), ".config", "opencode", "opencode.jsonc")
const serversPath = arg("--servers")
let servers = []
try {
if (arg("--url")) {
  servers = [normalizeServer("remote", { url: arg("--url") })]
} else if (arg("--cmd")) {
  servers = [normalizeServer("stdio", { command: arg("--cmd").split(/\s+/) })]
} else if (serversPath) {
  if (!existsSync(serversPath)) {
    console.error(`no such servers file: ${serversPath}`)
    process.exit(2)
  }
  servers = serversFromList(readJsonc(serversPath))
} else if (existsSync(cfgPath)) {
  servers = serversFromConfig(readJsonc(cfgPath))
}
} catch (err) {
  console.error(err.message)
  process.exit(2)
}

if (!servers.length) {
  console.error("no MCP servers found — pass --url, --cmd or --servers <file>, or point --config at your config")
  process.exit(2)
}

const report = await doctor(servers, { timeoutMs: Number(arg("--timeout") || 15000) })

if (argv.includes("--json")) {
  console.log(JSON.stringify(report, null, 2))
} else {
  console.log(`\nchecked ${report.total} server(s): ${report.healthy} healthy, ${report.broken} broken\n`)
  for (const r of report.results) {
    if (r.ok) {
      console.log(`  ✓ ${r.name}  ${r.tools} tools  ${r.latencyMs}ms`)
      if (r.toolNames.length) console.log(`      ${r.toolNames.slice(0, 8).join(", ")}${r.toolNames.length > 8 ? " …" : ""}`)
    } else {
      console.log(`  ✗ ${r.name}  ${r.problem}${r.error ? " — " + r.error : ""}`)
    }
  }
  if (report.broken) {
    console.log(`\n${report.broken} server(s) need attention`)
  }
}
// CI reads the exit code, not the pretty output: --json must fail the build too.
if (report.broken) process.exitCode = 1
