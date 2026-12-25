import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { normalizeServer, serversFromList } from "../src/index.js"

const CLI = fileURLToPath(new URL("../bin/mcp-doctor.js", import.meta.url))
const FIXTURE = fileURLToPath(new URL("./fixtures/mini-mcp.js", import.meta.url))

function withServersFile(data, fn) {
  const dir = mkdtempSync(join(tmpdir(), "mcp-doctor-"))
  const file = join(dir, "servers.json")
  writeFileSync(file, JSON.stringify(data, null, 2))
  try {
    return fn(file)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function run(args) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" })
}

test("serversFromList reads a map of name -> entry", () => {
  const list = serversFromList({
    fs: { command: ["npx", "-y", "server-fs"] },
    remote: { url: "https://example.com/mcp" },
    off: { url: "https://off.example/mcp", enabled: false },
  })
  assert.deepEqual(list.map((s) => s.name), ["fs", "remote"])
  assert.equal(list[0].type, "local")
  assert.equal(list[1].type, "remote")
})

test("serversFromList reads an array of named entries", () => {
  const list = serversFromList([
    { name: "a", command: ["node", "a.js"] },
    { name: "b", url: "https://b.example/mcp" },
    { name: "c", url: "https://c.example/mcp", enabled: false },
  ])
  assert.deepEqual(list.map((s) => s.name), ["a", "b"])
})

test("serversFromList unwraps a servers key and names unnamed entries", () => {
  const list = serversFromList({ servers: [{ url: "https://a.example/mcp" }] })
  assert.equal(list.length, 1)
  assert.equal(list[0].name, "server-1")
})

test("a server literally named servers is not mistaken for the wrapper", () => {
  const list = serversFromList({ servers: { command: ["node", "s.js"] } })
  assert.equal(list.length, 1)
  assert.equal(list[0].name, "servers")
  assert.equal(list[0].type, "local")
})

test("normalizeServer accepts command as a string with args", () => {
  const s = normalizeServer("x", { command: "npx", args: ["-y", "server"] })
  assert.deepEqual(s.command, ["npx", "-y", "server"])
})

test("--servers exits 1 when a server is broken", () => {
  withServersFile({ broken: { command: ["definitely-not-a-real-mcp-command-xyz"] } }, (file) => {
    const r = run(["--servers", file, "--json", "--timeout", "5000"])
    assert.equal(r.status, 1, r.stderr)
    const report = JSON.parse(r.stdout)
    assert.equal(report.broken, 1)
    assert.equal(report.results[0].name, "broken")
  })
})

test("--servers exits 0 when every server answers", () => {
  withServersFile({ mini: { command: [process.execPath, FIXTURE] } }, (file) => {
    const r = run(["--servers", file, "--json", "--timeout", "10000"])
    assert.equal(r.status, 0, r.stderr + r.stdout)
    const report = JSON.parse(r.stdout)
    assert.equal(report.total, 1)
    assert.equal(report.healthy, 1)
    assert.equal(report.results[0].tools, 1)
    assert.equal(report.results[0].toolNames[0], "ping")
  })
})

test("--servers with no servers is a usage error", () => {
  withServersFile({}, (file) => {
    const r = run(["--servers", file])
    assert.equal(r.status, 2)
    assert.match(r.stderr, /no MCP servers found/)
  })
})

test("args as a string is a clear error, not split by characters", () => {
  assert.throws(() => normalizeServer("x", { command: "node", args: "-e x" }), /args must be an array/)
})

test("serversFromList unwraps mcpServers (Claude Desktop format)", () => {
  const list = serversFromList({ mcpServers: { fs: { command: "npx", args: ["-y", "server-fs"] } } })
  assert.equal(list.length, 1)
  assert.equal(list[0].name, "fs")
  assert.deepEqual(list[0].command, ["npx", "-y", "server-fs"])
})

test("--servers with invalid JSON exits 2 without a stack", () => {
  const dir = mkdtempSync(join(tmpdir(), "mcp-doctor-"))
  const file = join(dir, "servers.json")
  writeFileSync(file, "{not json")
  try {
    const r = run(["--servers", file])
    assert.equal(r.status, 2)
    assert.match(r.stderr, /invalid JSON/)
    assert.doesNotMatch(r.stderr, /at .*\.js:/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test("--servers without a value is a usage error", () => {
  const r = run(["--servers"])
  assert.equal(r.status, 2)
  assert.match(r.stderr, /--servers needs a value/)
})

test("a hung server times out and the CLI process exits with code 1", () => {
  withServersFile({ hung: { command: [process.execPath, "-e", "setTimeout(() => {}, 60000)"] } }, (file) => {
    const started = Date.now()
    const r = spawnSync(process.execPath, [CLI, "--servers", file, "--json", "--timeout", "1000"],
      { encoding: "utf8", timeout: 20000 })
    assert.equal(r.error, undefined, "CLI must exit on its own, not be killed")
    assert.equal(r.status, 1, r.stderr + r.stdout)
    assert.ok(Date.now() - started < 15000, "must not wait for the hung server")
    const report = JSON.parse(r.stdout)
    assert.equal(report.broken, 1)
    assert.match(report.results[0].problem, /did not answer in time/)
  })
})
