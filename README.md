# Twinfield MCP

A [Model Context Protocol](https://modelcontextprotocol.io) (MCP) server for [Twinfield](https://www.twinfield.com), built on the [Twinfield JavaScript SDK](https://github.com/solvebeam/twinfield-js). Connect Claude, ChatGPT, Cursor or any other MCP client to your Twinfield administrations.

- **No client ID needed**: log in with your own Twinfield account through [Twinfield Connect](https://github.com/solvebeam/twinfield-connect).
- **Close to the Twinfield API**: the tools follow the Twinfield web services (Finder, browse data, ProcessXml) and use the Twinfield terms, so the [Twinfield documentation](https://developers.twinfield.com/documentation/api/) applies.
- **Runs anywhere**: stdio with `npx`, or in your own server or Cloudflare Worker with `createTwinfieldMcpServer()`.

> **Status:** read-only tools. Write tools (dimensions, draft transactions) follow. Until 1.0 the tools can still change.

This is not an official product of Wolters Kluwer.

## Use it locally

Log in once. You need a Twinfield account, but no client ID of your own:

```sh
npx twf login
```

Then add the server to your MCP client, e.g. Claude Code:

```sh
claude mcp add twinfield -- npx -y @solvebeam/twinfield-mcp
```

Or in the configuration of Claude Desktop, Cursor and others:

```json
{
	"mcpServers": {
		"twinfield": {
			"command": "npx",
			"args": ["-y", "@solvebeam/twinfield-mcp"],
			"env": { "TWINFIELD_OFFICE": "1000" }
		}
	}
}
```

| Environment variable | Description |
| --- | --- |
| `TWINFIELD_OFFICE` | The office to use when a tool call names none. Optional. |
| `TWINFIELD_PROFILE` | The profile of `twf login`, default `default`. |
| `TWINFIELD_REFRESH_TOKEN` | Instead of `twf login`: a refresh token, with `TWINFIELD_CLIENT_ID` and `TWINFIELD_CLIENT_SECRET` (your own Twinfield client) or `TWINFIELD_CONNECT_CLIENT_ID` and `TWINFIELD_CONNECT_CLIENT_SECRET`. |

## Tools

| Tool | Description |
| --- | --- |
| `get_session` | The logged-in user and organisation. |
| `list_offices` | The offices (administrations) the user has access to. |
| `get_office` | An office with all its settings. |
| `finder_search` | The Finder: search dimensions (customers, suppliers, general ledger accounts, …), day books, VAT codes, periods and more. |
| `get_browse_definition` | The fields of a browse code, and which can be a criterion. |
| `list_browse_fields` | Browse fields with their data type and fixed values. |
| `browse` | Financial data with a browse code, e.g. general ledger details (030_3) or open customer items (100). |
| `list_periods` | The years of an office, or the periods of a year. |
| `read` | One item with ProcessXml read, as Twinfield XML: a dimension, transaction, sales invoice, article, VAT code, user or project rate. |

All tools are read-only and say so with the `readOnlyHint` annotation.

## Use it in your own server

`createTwinfieldMcpServer()` returns an `McpServer` of the [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk). It runs wherever the Twinfield SDK runs: Node.js 22+, Cloudflare Workers, Bun and Deno.

```ts
import { RefreshTokenProvider, Twinfield } from '@solvebeam/twinfield';
import { createTwinfieldMcpServer } from '@solvebeam/twinfield-mcp';

const twinfield = new Twinfield({ tokens: new RefreshTokenProvider({ oauth, refreshToken }) });
const server = createTwinfieldMcpServer({ twinfield, defaultOffice: '1000' });

await server.connect(transport); // e.g. Streamable HTTP
```

Create a server per user: the tools act with the access of the Twinfield login of the client.

## Development

```sh
npm install
npm run lint
npm run typecheck
npm test
npm run build
npm run inspector # the MCP Inspector with the built server
```

## License

MIT
