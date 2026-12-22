import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { companyClient, officeParameter, type ToolContext } from '../context.js';
import { run, textResult } from '../result.js';
import { readOnly } from './annotations.js';

/** The ProcessXml read requests and their elements after `<type>`, as documented by Twinfield. */
const readTypes = {
	dimensions: ['office', 'dimtype', 'code'],
	transaction: ['office', 'code', 'number'],
	salesinvoice: ['office', 'code', 'invoicenumber'],
	article: ['office', 'code'],
	vat: ['office', 'code'],
	user: ['office', 'code'],
	projectrate: ['office', 'code'],
} as const satisfies Record<string, readonly string[]>;

type ReadType = keyof typeof readTypes;

const description = `Read one item with the Twinfield XML web services (ProcessXml), and get the XML response of Twinfield as is, with all its fields. The office of the call is used as \`<office>\`.

- dimensions: a dimension. \`dimtype\` DEB (customer), CRD (supplier), BAS or PNL (general ledger account), KPL (cost center), PRJ (project), AST (fixed asset), ACT (activity); \`code\` e.g. \`1000\`.
- transaction: a transaction. \`code\` the day book, e.g. \`VRK\`; \`number\` the transaction number, e.g. \`202600003\`.
- salesinvoice: a sales invoice of the invoicing module. \`code\` the invoice type, e.g. \`FACTUUR\`; \`invoicenumber\`.
- article, vat, user, projectrate: \`code\`.

Use finder-search to find codes. See https://developers.twinfield.com/documentation/api/`;

export function registerReadTools(server: McpServer, context: ToolContext): void {
	server.registerTool(
		'read',
		{
			title: 'Read (ProcessXml)',
			description,
			inputSchema: z.object({
				office: officeParameter,
				type: z.enum(Object.keys(readTypes) as [ReadType, ...ReadType[]]),
				dimtype: z.string().optional().describe('For `dimensions`: the dimension type, e.g. `DEB`.'),
				code: z.string().min(1).describe('The code: of the dimension, day book, invoice type, article, …'),
				number: z.string().optional().describe('For `transaction`: the transaction number.'),
				invoicenumber: z.string().optional().describe('For `salesinvoice`: the invoice number.'),
			}),
			annotations: readOnly,
		},
		({ office, type, ...values }) =>
			run(async () => {
				const client = companyClient(context, office);
				const elements: Record<string, string | undefined> = { ...values, office: client.companyCode };
				const children = readTypes[type].map((name) => {
					const value = elements[name];

					if (value === undefined || value === '') {
						throw new TypeError(`Reading ${type} needs \`${name}\`.`);
					}

					return `<${name}>${escapeXml(value)}</${name}>`;
				});
				const result = await client.processXml(`<read><type>${type}</type>${children.join('')}</read>`);

				return textResult(result.xml);
			}),
	);
}

function escapeXml(value: string): string {
	return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}
