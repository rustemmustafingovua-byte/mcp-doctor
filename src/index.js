/**
 * mcp-doctor — health check for MCP servers.
 *
 * Probes a server (stdio or streamable HTTP), lists its tools, measures
 * latency and classifies why it failed: bad command, missing key, wrong URL,
 * handshake error, timeout.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"

export const FAILURE = {
  SPAWN: "cannot start the server process",
  HANDSHAKE: "the server did not complete the MCP handshake",
  TIMEOUT: "the server did not answer in time",
  AUTH: "the server rejected the credentials",
  EMPTY: "the server exposes no tools",
  OK: "ok",
}

export function classify(err) {
  const text = String(err?.message ?? err ?? "")
  if (/ENOENT|not found|command not found|spawn/i.test(text)) return FAILURE.SPAWN
  if (/401|403|unauthorized|forbidden|unauthenticated/i.test(text)) return FAILURE.AUTH
  if (/timeout|timed out|abort/i.test(text)) return FAILURE.TIMEOUT
  if (/handshake|initialize|protocol/i.test(text)) return FAILURE.HANDSHAKE
  return FAILURE.HANDSHAKE
}

/** Describe a server entry from an OpenCode-style config. */
export function normalizeServer(name, entry) {
  if (typeof entry === "string") return { name, type: "remote", url: entry }
  if (entry?.url) return { name, type: "remote", url: entry.url, headers: entry.headers }
  if (entry?.command) {
    // OpenCode writes `command` as an array, Claude Desktop writes a string plus `args`.
    // probe() destructures the array, so both have to arrive as one.
    if (entry.args !== undefined && !Array.isArray(entry.args)) {
      throw new Error(`server "${name}": args must be an array, got ${typeof entry.args}`)
    }
    if (!Array.isArray(entry.command) && typeof entry.command !== "string") {
      throw new Error(`server "${name}": command must be a string or an array`)
    }
    const command = typeof entry.command === "string" ? [entry.command, ...(entry.args || [])] : entry.command
    return { name, type: "local", command, args: entry.args, env: entry.env, cwd: entry.cwd }
  }
  return { name, type: "unknown" }
}

/**
 * Probe one server.
 * @param {object} server normalized server
 * @param {object} [opts]
 * @param {number} [opts.timeoutMs]
 */
export async function probe(server, opts = {}) {
  const timeoutMs = opts.timeoutMs ?? 15000
  const started = Date.now()
  let transport
  let client
  const withTimeout = async (promise, what) => {
    let timerId
    const timer = new Promise((_, reject) => {
      timerId = setTimeout(() => reject(new Error(`timeout: ${what} no answer in ${timeoutMs}ms`)), timeoutMs)
    })
    try { return await Promise.race([promise, timer]) } finally { clearTimeout(timerId) }
  }
  try {
    if (server.type === "remote") {
      transport = new StreamableHTTPClientTransport(new URL(server.url), {
        requestInit: { headers: server.headers },
      })
    } else if (server.type === "local") {
      const [command, ...args] = server.command || []
      if (!command) throw new Error(`server "${server.name}": missing command`)
      transport = new StdioClientTransport({
        command, args,
        env: { ...(process.env ?? {}), ...(server.env || {}) },
        cwd: server.cwd || process.cwd(),
        stderr: "ignore",
      })
    } else {
      throw new Error(`server "${server.name}": unknown entry, expected command or url`)
    }
    client = new Client({ name: "mcp-doctor", version: "0.1.0" }, { capabilities: {} })
    await withTimeout(client.connect(transport), "handshake")
    const listed = await withTimeout(client.listTools(), "listTools")
    const tools = listed.tools || []
    const problem = tools.length === 0 ? FAILURE.EMPTY : null
    return { name: server.name, type: server.type, ok: !problem, problem,
      tools: tools.length, toolNames: tools.map((t) => t.name), latencyMs: Date.now() - started }
  } catch (err) {
    return { name: server.name, type: server.type, ok: false, problem: classify(err),
      error: String(err?.message ?? err).slice(0, 300), tools: 0, toolNames: [],
      latencyMs: Date.now() - started }
  } finally {
    // A hung server must not keep the CLI (and CI) alive: always tear down
    // the client and transport, which kills the stdio child process.
    try { await client?.close() } catch {}
    try { await transport?.close() } catch {}
  }
}

/** Probe many servers, in parallel. */
export async function doctor(servers, opts = {}) {
  const results = await Promise.all(servers.map((s) => probe(s, opts)))
  const healthy = results.filter((r) => r.ok).length
  return {
    total: results.length,
    healthy,
    broken: results.length - healthy,
    results,
    summary: results.map((r) => `${r.ok ? "✓" : "✗"} ${r.name} — ${r.ok ? r.tools + " tools, " + r.latencyMs + "ms" : r.problem}`),
  }
}

/** Read servers out of an OpenCode-style config object. */
export function serversFromConfig(config) {
  const mcp = config?.mcp || {}
  return Object.entries(mcp)
    .filter(([, v]) => v && v.enabled !== false)
    .map(([name, v]) => normalizeServer(name, v))
}

/**
 * Read servers from a --servers file: a list of `{ name, ... }` entries, a map
 * of name -> entry, or either of those under a `servers` key.
 */
export function serversFromList(data) {
  let list = data
  if (data && typeof data === "object" && !Array.isArray(data)) {
    const inner = data.servers ?? data.mcpServers
    const isEntry =
      typeof inner === "string" ||
      (inner && typeof inner === "object" && ("command" in inner || "url" in inner))
    if (inner !== undefined && !isEntry) list = inner
  }
  if (Array.isArray(list)) {
    return list
      .filter((entry) => entry && entry.enabled !== false)
      .map((entry, i) => normalizeServer(entry.name || `server-${i + 1}`, entry))
  }
  if (list && typeof list === "object") {
    return Object.entries(list)
      .filter(([, v]) => v && v.enabled !== false)
      .map(([name, v]) => normalizeServer(name, v))
  }
  return []
}
