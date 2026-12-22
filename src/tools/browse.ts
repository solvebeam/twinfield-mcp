import type { McpServer } from '@modelcontextprotocol/server';
import { BrowseCode, browseCodeLabel } from '@solvebeam/twinfield';
import { z } from 'zod';
import { companyClient, officeParameter, type ToolContext } from '../context.js';
import { jsonResult, run } from '../result.js';
import { readOnly } from './annotations.js';

const browseCodes = Object.values(BrowseCode)
	.map((code) => `- ${code}: ${browseCodeLabel(code)}`)
	.join('\n');

const codeParameter = z.string().min(1).describe('The browse code, e.g. `030_3` or `100`.');

const criterion = z.object({
	field: z.string().describe('The field, e.g. `fin.trs.head.yearperiod`.'),
	operator: z.enum(['equal', 'like', 'between', 'notbetween']),
	from: z
		.string()
		.describe(
			'The value, or the start of the range. Periods as `yyyy/pp` (e.g. `2026/01`), dates as `yyyymmdd`, date and time as `yyyymmddhhmmss` in UTC. `like` takes `*` and `?`.',
		),
	to: z.string().optional().describe('The end of the range, for `between` and `notbetween`.'),
});

export function registerBrowseTools(server: McpServer, context: ToolContext): void {
	server.registerTool(
		'get-browse-definition',
		{
			title: 'Get browse definition',
			description: `The columns of a browse code: per field the label, whether it is visible (a field that is not visible can only be a criterion), and whether it can be a criterion. Read it before you call browse.

Browse codes:
${browseCodes}

See https://developers.twinfield.com/documentation/api/request-data/browse-data`,
			inputSchema: z.object({ office: officeParameter, code: codeParameter }),
			annotations: readOnly,
		},
		({ office, code }) =>
			run(context, async (context) => {
				const { company: _company, ...definition } = await companyClient(context, office).browseDefinitions.get(code);

				return jsonResult(definition);
			}),
	);

	server.registerTool(
		'list-browse-fields',
		{
			title: 'List browse fields',
			description:
				'The browse fields with their data type, and for fields with a fixed list of values (e.g. `fin.trs.head.status`) the values to use in a criterion.',
			inputSchema: z.object({
				office: officeParameter,
				prefix: z
					.string()
					.optional()
					.describe('Only fields that start with this, e.g. `fin.trs.head.` or `fin.trs.line.matchstatus`.'),
			}),
			annotations: readOnly,
		},
		({ office, prefix }) =>
			run(context, async (context) => {
				const fields = await companyClient(context, office).browseDefinitions.fields();

				return jsonResult({
					fields: prefix === undefined ? fields : fields.filter((field) => field.code.startsWith(prefix)),
				});
			}),
	);

	server.registerTool(
		'browse',
		{
			title: 'Browse data',
			description: `Request financial data with a browse code, e.g. general ledger details (030_3), customer transactions (100) or supplier transactions (200). Ask only for the columns you need: Twinfield returns all rows at once.

- Without a criterion on \`fin.trs.head.status\` you also get draft transactions; use \`equal\` with \`normal\` for final and provisional transactions.
- A criterion on a field that is not a column only selects. Some fields can only be a criterion, e.g. \`fin.trs.head.yearperiod\` in 030_3.
- A whole year: \`between\` \`2026/00\` and \`2026/55\`.

Call get-browse-definition first for the fields of a browse code.`,
			inputSchema: z.object({
				office: officeParameter,
				code: codeParameter,
				columns: z.array(z.string()).min(1).describe('The fields in the result, in this order.'),
				criteria: z.array(criterion).default([]).describe('The selection criteria.'),
				sort: z
					.array(z.object({ field: z.string(), order: z.enum(['ascending', 'descending']).default('ascending') }))
					.max(3)
					.default([])
					.describe('Sort on at most 3 fields. Not every browse code sorts.'),
				maxRows: z
					.number()
					.int()
					.min(1)
					.max(5000)
					.default(500)
					.describe('Return at most this many rows; `totalRows` says how many there are.'),
			}),
			annotations: readOnly,
		},
		({ office, code, columns, criteria, sort, maxRows }) =>
			run(context, async (context) => {
				let query = companyClient(context, office)
					.browse(code)
					.columns(...columns);

				for (const { field, operator, from, to } of criteria) {
					switch (operator) {
						case 'equal':
							query = query.equal(field, from);
							break;
						case 'like':
							query = query.like(field, from);
							break;
						case 'between':
							query = query.between(field, from, requireTo(field, to));
							break;
						case 'notbetween':
							query = query.notBetween(field, from, requireTo(field, to));
							break;
					}
				}

				for (const { field, order } of sort) {
					query = query.sortBy(field, order);
				}

				const result = await query.get();

				return jsonResult({
					columns: result.columns,
					totalRows: result.length,
					truncated: result.length > maxRows,
					rows: result.rows.slice(0, maxRows).map((row) => row.values()),
				});
			}),
	);
}

function requireTo(field: string, to: string | undefined): string {
	if (to === undefined) {
		throw new TypeError(`The criterion on ${field} needs \`to\`.`);
	}

	return to;
}
