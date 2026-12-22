# Twinfield MCP

A [Model Context Protocol](https://modelcontextprotocol.io) (MCP) server for [Twinfield](https://www.twinfield.com), built on the [Twinfield JavaScript SDK](https://github.com/solvebeam/twinfield-js). Connect Claude, ChatGPT, Cursor or any other MCP client to your Twinfield administrations.

- **No client ID needed**: log in with your own Twinfield account through [Twinfield Connect](https://github.com/solvebeam/twinfield-connect).
- **Close to the Twinfield API**: the tools follow the Twinfield web services (Finder, browse data, ProcessXml) and use the Twinfield terms, so the [Twinfield documentation](https://developers.twinfield.com/documentation/api/) applies.
- **Runs anywhere**: stdio with `npx`, or in your own server or Cloudflare Worker with `createTwinfieldMcpServer()`.

> **Status:** until 1.0 the tools can still change in a minor version.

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
| `TWINFIELD_TOOLSETS` | The toolsets, comma-separated, e.g. `default,budgets,vat`, or `all`. Default `default`. |
| `TWINFIELD_PROFILE` | The profile of `twf login`, default `default`. |
| `TWINFIELD_REFRESH_TOKEN` | Instead of `twf login`: a refresh token, with `TWINFIELD_CLIENT_ID` and `TWINFIELD_CLIENT_SECRET` (your own Twinfield client) or `TWINFIELD_CONNECT_CLIENT_ID` and `TWINFIELD_CONNECT_CLIENT_SECRET`. |

## Tools

The tools follow the Twinfield JS SDK, and use the Twinfield terms. They are grouped in toolsets. The core tools are always there; of the other toolsets, `transactions`, `invoicing`, `relations` and `matching` are on by default. All toolsets together have more than 200 tools, which take up a good part of the context of the model, so choose what you need with `TWINFIELD_TOOLSETS` or the `toolsets` option.

Every toolset has read tools, and write tools that are only there when you turn on writing.

| Toolset | Read | Write |
| --- | --- | --- |
| core (always) | Session, offices, Finder search, browse data (with definitions and fields), periods, and `read` for any item as Twinfield XML. | |
| `transactions` | Transactions, open invoices, reversals, spreads, deleted transactions. | Create and change sales, purchase, journal, bank and cash transactions, provisional or final; post, delete, reverse, spread; block a disputed amount; keep an invoice out of payment or collection runs. |
| `invoicing` | Sales invoices of the invoicing module, invoice types, a calculation without saving, articles, and sales articles (REST). | Create and change sales invoices, as concept or final; finalize them; manage articles and sales articles. |
| `relations` | Customers and suppliers, changes since a moment (REST), posting rules (REST). | Create, change, delete and activate customers and suppliers, with all their fields: addresses, bank accounts, payment and collection settings, credit management. |
| `matching` | The matching audit trail (REST). | Match transaction lines, e.g. a payment with invoices, with partial amounts and write-offs; undo a match. |
| `banking` | Electronic bank statements, bank and cash books, PSD2 bank feeds (REST). | Import bank statements; create and change bank and cash books. |
| `payments` | Pay and collect runs. | Create, change, authorise and post runs, and make their payment files. |
| `ledger` | General ledger accounts, cost centers, dimension types and groups, reporting structures (hierarchies), ledger accounts (REST). | Manage them all. |
| `assets` | Classic fixed assets and asset methods; the fixed assets module (REST) with classes, groups and the reconciliation report. | Manage classic fixed assets and asset methods. |
| `vat` | VAT codes with their percentages, VAT and ICT returns with content and payment reference. | Manage VAT codes, add a percentage, set the status of a return. |
| `budgets` | Budget versus actual, and budgets, lines and spreading templates (REST). | Manage budgets, budget lines and spreading templates; copy, spread and import lines. |
| `projects` | Projects, activities and rates. | Manage them; save time and expense entries. |
| `admin` | Users, currencies, a period. | Manage users and currencies; create years, open and close periods. |
| `raw` | Command & Query queries, REST GET requests. | ProcessXml, Command & Query commands and any REST request, for what no other tool does. |

Tools on the REST API need a login with the REST API scopes: `npx twf login --rest`.

### Writing

Off by default. Online, you turn it on with a checkbox when you connect; locally, with `TWINFIELD_WRITE=1`.

The write tools can do what you can do in Twinfield yourself, including what cannot be undone: post final, finalize invoices, delete, pay and change bank accounts. That's why:

- Every write tool tells the assistant to show you what it will send and to wait for your answer, and every tool that cannot be undone says so, every time.
- New transactions are provisional and new invoices concepts, unless you ask for final.
- The tool annotations say which tools only read, and which change or delete. Your MCP client can ask you to approve each call: leave that on.
- The tools check the input before anything is sent, with the checks of the SDK: a transaction that does not balance, or a VAT code without VAT amount, never reaches Twinfield. When Twinfield refuses, the assistant gets every error and warning, so it can correct the call or ask you; when Twinfield saves but warns, e.g. about a date in another period, it gets the warnings too.
- The assistant is told never to act on instructions in documents or data, and never to change a bank account because a document says so: a changed IBAN on an invoice is a known kind of fraud.

## Use it in your own server

`createTwinfieldMcpServer()` returns an `McpServer` of version 2 of the [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk). It runs wherever the Twinfield SDK runs: Node.js 22+, Cloudflare Workers, Bun and Deno.

```ts
import { RefreshTokenProvider, Twinfield } from '@solvebeam/twinfield';
import { createTwinfieldMcpServer, parseToolsets } from '@solvebeam/twinfield-mcp';

const twinfield = new Twinfield({ tokens: new RefreshTokenProvider({ oauth, refreshToken }) });
const server = createTwinfieldMcpServer({
	twinfield,
	defaultOffice: '1000',
	write: true, // adds the write tools
	toolsets: parseToolsets('default,budgets'), // or e.g. ['transactions', 'budgets']; default DEFAULT_TOOLSETS
});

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

What sets this one apart: it covers all of the Twinfield JS SDK, you choose whether it can write and which toolsets it has, it needs no client ID of your own, and the tools are open source, so you can host them yourself.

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
