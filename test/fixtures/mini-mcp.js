// A minimal MCP stdio server with one tool: the healthy side of the --servers tests.
import { Server } from "@modelcontextprotocol/sdk/server/index.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js"

const server = new Server({ name: "mini-mcp", version: "1.0.0" }, { capabilities: { tools: {} } })
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "ping",
      description: "Replies with pong.",
      inputSchema: { type: "object", properties: {} },
    },
  ],
}))
await server.connect(new StdioServerTransport())
