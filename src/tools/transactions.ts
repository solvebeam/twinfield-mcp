import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { companyClient, officeParameter, type ToolContext } from '../context.js';
import { jsonResult, run } from '../result.js';
import { amount, create, date, ignoreWarnings, writeRules } from './write.js';

const debitCredit = z.enum(['debit', 'credit']);

const lineFields = {
	dim1: z.string().min(1).describe('General ledger account, e.g. `4500`.'),
	dim2: z
		.string()
		.optional()
		.describe('Cost center; or the customer or supplier, with the accounts receivable or payable account as dim1.'),
	dim3: z.string().optional().describe('Project or asset.'),
	value: amount.describe('Amount without VAT, e.g. `100.00`.'),
	vatCode: z.string().optional().describe('VAT code. Sales and purchase have different codes, e.g. `VH` and `IH`.'),
	vatValue: amount.optional().describe('The VAT amount. Required with a VAT code.'),
	description: z.string().max(40).optional(),
	comment: z.string().max(255).optional(),
	invoiceNumber: z.string().max(40).optional().describe('For a customer or supplier: the invoice this line pays.'),
	lineDate: date.optional().describe('Currency date, `yyyy-mm-dd`. Only when the day book asks for it.'),
};

const headerFields = {
	office: officeParameter,
	dayBook: z.string().min(1).describe('Day book code. Find it with finder-search, type `TRS`.'),
	date: date.describe('Transaction date, `yyyy-mm-dd`.'),
	period: z
		.string()
		.regex(/^\d{4}\/\d{2}$/)
		.optional()
		.describe('Period, `yyyy/pp`. Without it, Twinfield derives it from the date.'),
	currency: z.string().length(3).optional().describe('Without it, the currency of the day book.'),
	ignoreWarnings,
};

const invoiceFields = {
	...headerFields,
	invoiceNumber: z.string().min(1).max(40),
	dueDate: date.optional().describe('Due date, `yyyy-mm-dd`.'),
	paymentReference: z.string().max(50).optional(),
	creditNote: z.boolean().default(false).describe('A credit note. Amounts stay positive.'),
	description: z.string().max(40).optional().describe('Description of the total line.'),
	lines: z
		.array(
			z.object({ ...lineFields, debitCredit: debitCredit.optional().describe('Only for a line on the other side.') }),
		)
		.min(1)
		.describe('The revenue or costs without VAT. The total line is calculated.'),
};

const provisional = `The transaction is provisional: a person can still change, delete or post it in Twinfield, but it does count in reports that include provisional transactions.

${writeRules}`;

export function registerTransactionTools(server: McpServer, context: ToolContext): void {
	server.registerTool(
		'create-sales-transaction',
		{
			title: 'Create sales transaction',
			description: `Book a sales invoice or credit note that was made outside Twinfield, as a provisional transaction in a sales day book (often \`VRK\`). To make an invoice in Twinfield itself, use create-sales-invoice.

${provisional}`,
			inputSchema: z.object({ ...invoiceFields, customer: z.string().min(1).describe('Customer code, e.g. `1000`.') }),
			annotations: create,
		},
		({ office, ignoreWarnings, ...input }) =>
			run(async () =>
				jsonResult(
					await companyClient(context, office).salesTransactions.create({
						...input,
						...warnings(ignoreWarnings, true),
					}),
				),
			),
	);

	server.registerTool(
		'create-purchase-transaction',
		{
			title: 'Create purchase transaction',
			description: `Book an invoice or credit note of a supplier, as a provisional transaction in a purchase day book (often \`INK\`). Check first with browse or finder-search whether the invoice is already booked.

${provisional}`,
			inputSchema: z.object({ ...invoiceFields, supplier: z.string().min(1).describe('Supplier code, e.g. `2000`.') }),
			annotations: create,
		},
		({ office, ignoreWarnings, ...input }) =>
			run(async () =>
				jsonResult(
					await companyClient(context, office).purchaseTransactions.create({
						...input,
						...warnings(ignoreWarnings, true),
					}),
				),
			),
	);

	server.registerTool(
		'create-journal-transaction',
		{
			title: 'Create journal transaction',
			description: `Make a journal entry (memoriaal), as a provisional transaction in a journal day book (often \`MEMO\`), e.g. to correct a transaction, reclassify costs or accrue. Debit and credit have to balance.

${provisional}`,
			inputSchema: z.object({
				...headerFields,
				lines: z.array(z.object({ ...lineFields, debitCredit })).min(2),
			}),
			annotations: create,
		},
		({ office, ignoreWarnings, ...input }) =>
			run(async () =>
				jsonResult(
					await companyClient(context, office).journalTransactions.create({ ...input, ...warnings(ignoreWarnings) }),
				),
			),
	);

	for (const [kind, title, account] of [
		['bank', 'Create bank transaction', 'BNK'],
		['cash', 'Create cash transaction', 'KAS'],
	] as const) {
		server.registerTool(
			`create-${kind}-transaction`,
			{
				title,
				description: `Book a ${kind} statement, as a provisional transaction in a ${kind} day book (e.g. \`${account}\`). This only records the payment: no money is moved.

${provisional}`,
				inputSchema: z.object({
					...headerFields,
					account: z.string().min(1).describe(`The general ledger account of the ${kind} book, e.g. \`1010\`.`),
					statementNumber: z.number().int().min(0).optional(),
					startValue: z
						.string()
						.regex(/^-?\d+(\.\d{1,2})?$/)
						.optional()
						.describe('Opening balance, e.g. `1000.00`. The closing balance is calculated from it.'),
					description: z.string().max(40).optional().describe('Description of the total line.'),
					lines: z
						.array(z.object({ ...lineFields, debitCredit }))
						.min(1)
						.describe('`credit` when money comes in, `debit` when it goes out.'),
				}),
				annotations: create,
			},
			({ office, ignoreWarnings, ...input }) =>
				run(async () => {
					const company = companyClient(context, office);
					const transactions = kind === 'bank' ? company.bankTransactions : company.cashTransactions;

					return jsonResult(await transactions.create({ ...input, ...warnings(ignoreWarnings) }));
				}),
		);
	}
}

function warnings(ignore: boolean, invoice = false): Record<string, boolean> {
	return ignore
		? { raiseWarnings: false, ignoreDateWarning: true, ...(invoice ? { ignoreDuplicateInvoiceWarning: true } : {}) }
		: {};
}
