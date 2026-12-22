import type { McpServer } from '@modelcontextprotocol/server';
import { FinderType } from '@solvebeam/twinfield';
import { z } from 'zod';
import { companyClient, officeParameter, type ToolContext } from '../context.js';
import { jsonResult, run } from '../result.js';
import { readOnly } from './annotations.js';

const finderTypes = Object.values(FinderType) as [FinderType, ...FinderType[]];

const description = `Search with the Twinfield Finder web service, e.g. for customers, suppliers, general ledger accounts, VAT codes, day books or periods. Returns the columns and rows as Twinfield gives them; read values by position, column names are in the language of the user.

Common types and options:
- DIM: dimensions, with option \`dimtype\`: DEB (customers), CRD (suppliers), BAS (balance sheet accounts), PNL (profit and loss accounts), KPL (cost centers), PRJ (projects), AST (fixed assets), ACT (activities).
- TRS: transaction types (day books), e.g. VRK (sales), INK (purchases), MEMO (journal).
- VAT: VAT codes, with option \`vattype\`: sales or purchase.
- PRD: periods. BNK: bank and cash books. CUR: currencies. USR: users. IVT: open invoices. OFF: offices.

The field to search in: 0 code and name (default), 1 code, 2 name; for DIM also 3 bank account, 4 address.

See https://developers.twinfield.com/documentation/api/request-data/finder`;

export function registerFinderTools(server: McpServer, context: ToolContext): void {
	server.registerTool(
		'finder-search',
		{
			title: 'Finder search',
			description,
			inputSchema: z.object({
				office: officeParameter,
				type: z.enum(finderTypes).describe('The Finder type, e.g. `DIM`.'),
				pattern: z
					.string()
					.default('*')
					.describe('`*` matches any characters, `?` one character, e.g. `13*` or `*Example*`.'),
				field: z.number().int().min(0).default(0).describe('The field to search in; 0 is code and name.'),
				options: z
					.record(z.string(), z.string())
					.default({})
					.describe('Finder options, e.g. `{ "dimtype": "DEB" }` or `{ "includehidden": "1" }` for hidden items too.'),
				limit: z.number().int().min(1).max(1000).default(100).describe('The maximum number of rows.'),
				offset: z.number().int().min(0).default(0).describe('The number of rows to skip, for the next page.'),
			}),
			annotations: readOnly,
		},
		({ office, type, pattern, field, options, limit, offset }) =>
			run(context, async (context) => {
				const client = type === FinderType.Offices ? context.twinfield : companyClient(context, office);
				let query = client.finder(type).pattern(pattern).field(field).limit(limit).offset(offset);

				for (const [name, value] of Object.entries(options)) {
					query = query.option(name, value);
				}

				const { totalRows, columns, rows } = await query.get();

				return jsonResult({ totalRows, offset, columns, rows });
			}),
	);
}
