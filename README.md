# Twinfield MCP

A [Model Context Protocol](https://modelcontextprotocol.io) (MCP) server for [Twinfield](https://www.twinfield.com), built on the [Twinfield JavaScript SDK](https://github.com/solvebeam/twinfield-js). Connect Claude, ChatGPT, Cursor or any other MCP client to your Twinfield administrations.

- **No client ID needed**: log in with your own Twinfield account through [Twinfield Connect](https://github.com/solvebeam/twinfield-connect).
- **Close to the Twinfield API**: the tools follow the Twinfield web services (Finder, browse data, ProcessXml) and use the Twinfield terms, so the [Twinfield documentation](https://developers.twinfield.com/documentation/api/) applies.
- **Runs anywhere**: stdio with `npx`, or in your own server or Cloudflare Worker with `createTwinfieldMcpServer()`.

> **Status:** the write tools are in beta: tested with recorded Twinfield responses, not yet with a live company. Try them in a test company first. Until 1.0 the tools can still change.

This is not an official product of Wolters Kluwer.

## Use it online

Add this address to Claude, ChatGPT or another MCP client, and log in with your Twinfield account. There is nothing to install:

```text
https://mcp.twinfield.solvebeam.com/mcp
```

For Claude Code:

```sh
claude mcp add --transport http twinfield https://mcp.twinfield.solvebeam.com/mcp
```

## Use it locally

> The package is not on npm yet. Until then, clone this repository, run `npm install`, and use `node dist/cli.js` instead of `npx -y @solvebeam/twinfield-mcp`.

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
| `TWINFIELD_WRITE` | `1` turns on the write tools. Without it, the server is read-only. |
| `TWINFIELD_PROFILE` | The profile of `twf login`, default `default`. |
| `TWINFIELD_REFRESH_TOKEN` | Instead of `twf login`: a refresh token, with `TWINFIELD_CLIENT_ID` and `TWINFIELD_CLIENT_SECRET` (your own Twinfield client) or `TWINFIELD_CONNECT_CLIENT_ID` and `TWINFIELD_CONNECT_CLIENT_SECRET`. |

## Tools

| Tool | Description |
| --- | --- |
| `get-session` | The logged-in user and organisation. |
| `list-offices` | The offices (administrations) the user has access to. |
| `get-office` | An office with all its settings. |
| `finder-search` | The Finder: search dimensions (customers, suppliers, general ledger accounts, …), day books, VAT codes, periods and more. |
| `get-browse-definition` | The fields of a browse code, and which can be a criterion. |
| `list-browse-fields` | Browse fields with their data type and fixed values. |
| `browse` | Financial data with a browse code, e.g. general ledger details (030_3) or open customer items (100). |
| `list-periods` | The years of an office, or the periods of a year. |
| `read` | One item with ProcessXml read, as Twinfield XML: a dimension, transaction, sales invoice, article, VAT code, user or project rate. |

These tools are read-only and say so with the `readOnlyHint` annotation.

### Write tools (beta)

Off by default. Online, you turn them on with a checkbox when you connect; locally, with `TWINFIELD_WRITE=1`.

| Tool | Description |
| --- | --- |
| `create-sales-transaction`, `create-purchase-transaction` | Book an invoice or credit note, as a provisional transaction. |
| `create-journal-transaction` | Make a journal entry, as a provisional transaction. |
| `create-bank-transaction`, `create-cash-transaction` | Book a bank or cash statement, as a provisional transaction. |
| `create-sales-invoice` | Make a concept sales invoice in Twinfield. |
| `create-customer`, `create-supplier` | Add a customer or supplier. |
| `update-customer`, `update-supplier` | Change the name, address, payment term, VAT code or website. |

What they cannot do, on purpose:

- **Make anything final.** A person posts the transaction or invoice in Twinfield. Provisional transactions do count in reports that include them.
- **Delete or change transactions.**
- **Set or change bank accounts and payment methods.** A forged invoice should never get an assistant to change an IBAN.

The tools tell the assistant to show you what it will save, and to wait for your answer. Your MCP client can also ask you to approve each call: leave that on.

## Use it in your own server

`createTwinfieldMcpServer()` returns an `McpServer` of version 2 of the [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk). It runs wherever the Twinfield SDK runs: Node.js 22+, Cloudflare Workers, Bun and Deno.

```ts
import { RefreshTokenProvider, Twinfield } from '@solvebeam/twinfield';
import { createTwinfieldMcpServer } from '@solvebeam/twinfield-mcp';

const twinfield = new Twinfield({ tokens: new RefreshTokenProvider({ oauth, refreshToken }) });
const server = createTwinfieldMcpServer({ twinfield, defaultOffice: '1000' }); // `write: true` adds the write tools

await server.connect(transport);
```

Over HTTP, e.g. in a Cloudflare Worker, pass it to `createMcpHandler()` of the MCP SDK, which makes a server per request:

```ts
import { createMcpHandler } from '@modelcontextprotocol/server';

const handler = createMcpHandler(() => createTwinfieldMcpServer({ twinfield }));

return handler.fetch(request);
```

Create a server per user: the tools act with the access of the Twinfield login of the client.

## Alternatives

We are not the only ones. Checked on 22 December 2026 from their own websites and READMEs, we have not used them. Something missing or wrong? Open an issue or a pull request.

- [iwebdevnl/twinfield-ai-connect](https://github.com/iwebdevnl/twinfield-ai-connect): Twinfield AI Connect by iWebDevelopment. Hosted, reads and writes after your approval. The free tier only reads.
- [Konnekta](https://konnekta.nl/koppelingen/claude-twinfield): hosted, reads and writes, with a free tier. Also for other accounting software.
- [Steckr](https://steckr.io/koppelingen/twinfield): hosted, reads, and writes when you turn it on. In beta, paid per team.
- [Peliqan](https://peliqan.io/blog/twinfield-mcp): hosted, reads from a copy in a data warehouse. Needs your own Twinfield client ID.
- [Apideck MCP Server](https://www.apideck.com/mcp-server/twinfield): hosted, one data model for many accounting packages.
- [CodeMill-Solutions/twinfield-mcp](https://github.com/CodeMill-Solutions/twinfield-mcp): local, reads and writes, drafts by default. Needs your own Twinfield client ID. MIT.
- [JensMyParcel/twinfield-mcp](https://github.com/JensMyParcel/twinfield-mcp): local, reads and writes, with a tool for nearly every operation of the web services. Needs your own Twinfield client ID.

What sets this one apart: you choose whether it can write, it never makes anything final, it needs no client ID of your own, and the tools are open source, so you can host them yourself.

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
