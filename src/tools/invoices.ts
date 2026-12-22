import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { companyClient, officeParameter, type ToolContext } from '../context.js';
import { jsonResult, run } from '../result.js';
import { amount, create, date, writeRules } from './write.js';

export function registerInvoiceTools(server: McpServer, context: ToolContext): void {
	server.registerTool(
		'create-sales-invoice',
		{
			title: 'Create sales invoice',
			description: `Make a concept sales invoice in the classic invoicing module of Twinfield. A person can change it and make it final in Twinfield; only then it is booked and can be sent. The API cannot delete a concept invoice.

Find the invoice types with finder-search, type \`INV\`, and the articles with type \`ART\`.

${writeRules}`,
			inputSchema: z.object({
				office: officeParameter,
				invoiceType: z.string().min(1).describe('E.g. `FACTUUR`.'),
				customer: z.string().min(1).describe('Customer code, e.g. `1000`.'),
				invoiceDate: date.optional().describe('`yyyy-mm-dd`. Without it, today.'),
				dueDate: date.optional().describe('`yyyy-mm-dd`. Without it, from the payment term of the customer.'),
				currency: z.string().length(3).optional(),
				headerText: z.string().optional(),
				footerText: z.string().optional(),
				lines: z
					.array(
						z.object({
							article: z
								.string()
								.min(1)
								.describe('Article code; `0` for a one-off line, `-` for a line with only text.'),
							subArticle: z.string().optional(),
							quantity: z
								.string()
								.regex(/^-?\d+(\.\d+)?$/)
								.optional()
								.describe('E.g. `2` or `1.5`; negative for a credit line. Default 1.'),
							unitPriceExcl: amount.optional().describe('Price without VAT, when it differs from the article.'),
							unitPriceInc: amount
								.optional()
								.describe('Price with VAT, for an invoice type with prices including VAT.'),
							vatCode: z.string().optional().describe('E.g. `VH`.'),
							description: z.string().max(110).optional().describe('Only for article `0` and `-`.'),
							dim1: z.string().optional().describe('Revenue account, for article `0`.'),
						}),
					)
					.min(1),
			}),
			annotations: create,
		},
		({ office, ...input }) =>
			run(async () =>
				jsonResult(await companyClient(context, office).salesInvoices.create({ ...input, status: 'concept' })),
			),
	);
}
