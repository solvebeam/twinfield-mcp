import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { ToolContext } from '../context.js';
import { jsonResult, run } from '../result.js';

const readOnly = { readOnlyHint: true, openWorldHint: true } as const;

export function registerOrganisationTools(server: McpServer, context: ToolContext): void {
	server.registerTool(
		'get_session',
		{
			title: 'Get session',
			description:
				'The logged-in Twinfield user: the user code and the organisation. Call it to check that the connection to Twinfield works.',
			annotations: readOnly,
		},
		() =>
			run(async () => {
				const { userCode, organisation, clusterUrl } = await context.twinfield.session();

				return jsonResult({ userCode, organisation, clusterUrl, defaultOffice: context.defaultOffice ?? null });
			}),
	);

	server.registerTool(
		'list_offices',
		{
			title: 'List offices',
			description:
				'The offices (companies, administrations) the user has access to, with code, name, company ID (GUID) and country. Most other tools need the code of an office.',
			inputSchema: {
				pattern: z
					.string()
					.default('*')
					.describe('Code or name pattern: `*` matches any characters, `?` one character, e.g. `*Holding*`.'),
			},
			annotations: readOnly,
		},
		({ pattern }) =>
			run(async () => {
				const offices = await context.twinfield.offices.search(pattern).toArray();

				return jsonResult({
					offices: offices.map(({ code, name, companyId, country, vatPeriod, startingQuarter }) => ({
						code,
						name,
						companyId,
						country,
						vatPeriod,
						startingQuarter,
					})),
				});
			}),
	);

	server.registerTool(
		'get_office',
		{
			title: 'Get office',
			description:
				'An office with all its settings: base currency, VAT and CoC numbers, address, and the general ledger accounts and day books it uses by default.',
			inputSchema: {
				code: z.string().min(1).describe('The office code, e.g. `1000`.'),
			},
			annotations: readOnly,
		},
		({ code }) =>
			run(async () => {
				const { organisation: _organisation, ...office } = await context.twinfield.offices.get(code);

				return jsonResult(office);
			}),
	);
}
