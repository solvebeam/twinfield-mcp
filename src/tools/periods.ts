import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { companyClient, officeParameter, type ToolContext } from '../context.js';
import { jsonResult, run } from '../result.js';
import { readOnly } from './annotations.js';

export function registerPeriodTools(server: McpServer, context: ToolContext): void {
	server.registerTool(
		'list-periods',
		{
			title: 'List periods',
			description:
				'The financial years of an office, or with `year` the periods of that year: number, name, end date and whether it is open. Period 0 is the opening balance, 55 the preceding journal entries.',
			inputSchema: z.object({
				office: officeParameter,
				year: z.number().int().min(1900).max(2999).optional().describe('The year, e.g. `2026`. Omit for the years.'),
			}),
			annotations: readOnly,
		},
		({ office, year }) =>
			run(context, async (context) => {
				const periods = companyClient(context, office).periods;

				if (year === undefined) {
					return jsonResult({ years: await periods.years() });
				}

				const list = await periods.list(year);

				return jsonResult({ year, periods: list.map(({ company: _company, ...period }) => period) });
			}),
	);
}
