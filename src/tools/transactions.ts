import type { McpServer } from '@modelcontextprotocol/server';
import type { Twinfield } from '@solvebeam/twinfield';
import { z } from 'zod';
import { companyClient, officeParameter, type ToolContext } from '../context.js';
import { jsonResult, run } from '../result.js';
import { readOnly } from './annotations.js';
import { withoutCompany } from './shared.js';
import {
	amount,
	date,
	ignoreWarnings,
	irreversible,
	irreversibleRules,
	period,
	signedAmount,
	update,
	writeRules,
} from './write.js';

const debitCredit = z.enum(['debit', 'credit']);

const dimension = z.string().min(1).max(16);

const rate = z
	.string()
	.regex(/^\d+(\.\d+)?$/, 'Use a positive number with a point, e.g. 0.9215.')
	.refine((value) => /[1-9]/.test(value), 'An exchange rate is not zero.');

const freeChar = z.string().length(1).optional();

const kinds = ['sales', 'purchase', 'journal', 'bank', 'cash'] as const;

type Kind = (typeof kinds)[number];

const kind = z
	.enum(kinds)
	.describe(
		'The kind of day book: `sales` (e.g. `VRK`), `purchase` (`INK`), `journal` (`MEMO`), `bank` (`BNK`) or `cash` (`KAS`).',
	);

const dayBook = z.string().min(1).describe('Day book code, e.g. `VRK`. Find it with finder-search, type `TRS`.');

const transactionNumber = z.number().int().min(1).describe('Transaction number, e.g. `202600012`.');

const performance = z
	.object({
		type: z.enum(['goods', 'services']),
		country: z
			.string()
			.regex(/^[A-Z]{2}$/)
			.optional()
			.describe('E.g. `DE`. Default: that of the customer.'),
		vatNumber: z.string().max(16).optional().describe('Default: that of the customer.'),
		date: date.optional().describe('Services only, and required for them.'),
	})
	.optional()
	.describe('Required with an ICT VAT code.');

const matches = z
	.array(
		z.object({
			matchDate: date,
			lines: z
				.array(
					z.object({
						dayBook: z.string().min(1),
						number: z.number().int().min(1),
						line: z.number().int().min(1).describe('Line ID; 1 is the total line of an invoice.'),
						matchValue: signedAmount.describe('Not zero.'),
					}),
				)
				.min(1),
		}),
	)
	.optional()
	.describe(
		'Lines of other transactions this line pays, e.g. line 1 of a sales invoice. Optional: Twinfield also matches by invoice number.',
	);

const lineFields = {
	dim1: dimension.describe('General ledger account, e.g. `4500`; `1300` with a customer as dim2.'),
	dim2: dimension.optional().describe('Cost center, or the customer or supplier.'),
	dim3: dimension.optional().describe('Project or asset.'),
	value: signedAmount.describe('Without VAT, positive: `debitCredit` gives the side.'),
	vatCode: z.string().optional().describe('E.g. `VH` (sales) or `IH` (purchase).'),
	vatValue: signedAmount
		.optional()
		.describe('Required with a VAT code, unless vatLines are given. Same sign as value.'),
	description: z.string().max(40).optional(),
	comment: z.string().max(255).optional(),
	invoiceNumber: z.string().max(40).optional().describe('For a customer or supplier: the invoice this line pays.'),
	dueDate: date.optional(),
	lineDate: date.optional().describe('Currency date, when the day book asks for it.'),
	rate: rate.optional().describe('Exchange rate to the base currency.'),
	baseValue: signedAmount.optional().describe('Amount in the base currency.'),
	repRate: rate.optional().describe('Exchange rate to the reporting currency.'),
	destinationCompany: z.string().min(1).optional().describe('Intercompany: office to post the line in.'),
	performance,
	freeChar,
	matches,
};

const vatLines = z
	.array(
		z.object({
			debitCredit,
			vatCode: z.string().min(1),
			value: amount,
			dim1: dimension.optional().describe('Default: the account of the VAT code.'),
			turnover: signedAmount.optional(),
			baseline: z.number().int().min(1).optional().describe('ID of the line the VAT belongs to.'),
			description: z.string().max(40).optional(),
			comment: z.string().max(255).optional(),
			performance,
			freeChar,
		}),
	)
	.optional()
	.describe('Rarely needed: a VAT code and amount on the lines is usually enough.');

/** The values every kind of transaction has, besides the day book and number. */
const commonShape = {
	date,
	period: period.optional().describe('Default: from the date.'),
	currency: z.string().length(3).optional().describe('Default: that of the day book.'),
	freeText1: z.string().optional(),
	freeText2: z.string().optional(),
	freeText3: z.string().optional(),
	vatLines,
	autoBalanceVat: z.boolean().optional().describe('Let Twinfield round VAT differences of at most two cents.'),
};

const invoiceShape = {
	...commonShape,
	invoiceNumber: z.string().min(1).max(40),
	dueDate: date.optional(),
	paymentReference: z.string().max(50).optional(),
	creditNote: z.boolean().optional().describe('Amounts stay positive.'),
	description: z.string().max(40).optional().describe('Description of the total line.'),
	comment: z.string().max(255).optional().describe('Comment on the total line.'),
	freeChar: freeChar.describe('Of the total line. `N` keeps it out of collection and payment runs.'),
	lines: z
		.array(
			z.object({ ...lineFields, debitCredit: debitCredit.optional().describe('Only for a line on the other side.') }),
		)
		.min(1)
		.describe('Revenue or costs without VAT. The total line is calculated.'),
};

/** A bank or cash statement. */
const statementShape = {
	...commonShape,
	account: dimension.describe('The general ledger account of the bank or cash book, e.g. `1010`.'),
	statementNumber: z.number().int().min(0).optional(),
	startValue: signedAmount.optional().describe('Opening balance; the closing balance is calculated.'),
	description: z.string().max(40).optional().describe('Description of the total line.'),
	lines: z
		.array(z.object({ ...lineFields, debitCredit }))
		.min(1)
		.describe('`credit` when money comes in, `debit` when it goes out.'),
};

const shapes = {
	sales: {
		...invoiceShape,
		customer: dimension.describe('Customer code, e.g. `1000`.'),
		receivablesAccount: dimension.optional().describe('Of the total line, e.g. `1300`. Default: that of the customer.'),
	},
	purchase: {
		...invoiceShape,
		supplier: dimension.describe('Supplier code, e.g. `2000`.'),
		payablesAccount: dimension.optional().describe('Of the total line, e.g. `1600`. Default: that of the supplier.'),
	},
	journal: {
		...commonShape,
		regime: z.enum(['Generic', 'Fiscal', 'Commercial', 'Economic']).optional().describe('Default `Generic`.'),
		lines: z
			.array(z.object({ ...lineFields, debitCredit }))
			.min(1)
			.describe('Debit and credit have to balance, with the VAT.'),
	},
	bank: statementShape,
	cash: statementShape,
};

const final = z
	.boolean()
	.default(false)
	.describe('Save as final: it can no longer be changed or deleted. Only when the user asks for it.');

const saveRules = `Provisional unless \`final\`: a provisional transaction can still be changed, deleted or posted.

${writeRules}

With \`final: true\`: ${irreversibleRules}`;

interface Resource {
	get(dayBook: string, number: number): Promise<unknown>;
	post(dayBook: string, number: number): Promise<void>;
	delete(dayBook: string, number: number, reason: string): Promise<void>;
}

function resource(company: Twinfield, kind: Kind): Resource {
	switch (kind) {
		case 'sales':
			return company.salesTransactions;
		case 'purchase':
			return company.purchaseTransactions;
		case 'journal':
			return company.journalTransactions;
		case 'bank':
			return company.bankTransactions;
		case 'cash':
			return company.cashTransactions;
	}
}

function warnings(ignore: boolean, kind: Kind): Record<string, boolean> {
	if (!ignore) {
		return {};
	}

	return {
		raiseWarnings: false,
		ignoreDateWarning: true,
		...(kind === 'sales' || kind === 'purchase' ? { ignoreDuplicateInvoiceWarning: true } : {}),
	};
}

const createDescriptions: Record<Kind, string> = {
	sales:
		'Book a sales invoice or credit note that was made outside Twinfield, in a sales day book (often `VRK`). To make an invoice in Twinfield itself, use create-sales-invoice.',
	purchase:
		'Book an invoice or credit note of a supplier, in a purchase day book (often `INK`). Check first with list-open-invoices, browse or finder-search whether the invoice is already booked.',
	journal:
		'Make a journal entry (memoriaal), in a journal day book (often `MEMO`), e.g. to correct a transaction, reclassify costs or accrue. Debit and credit have to balance. An opening balance goes in period 0.',
	bank: 'Book a bank statement, in a bank day book (e.g. `BNK`). This only records the payment: no money is moved. Use `matches` on a line to match it with the invoice it pays.',
	cash: 'Book a cash statement, in a cash day book (e.g. `KAS`). This only records the payment: no money is moved.',
};

/** The kinds of transaction a field of update-transaction belongs to; other fields belong to all kinds. */
const fieldKinds: Record<string, readonly Kind[]> = {
	description: ['sales', 'purchase', 'bank', 'cash'],
	invoiceNumber: ['sales', 'purchase'],
	dueDate: ['sales', 'purchase'],
	paymentReference: ['sales', 'purchase'],
	creditNote: ['sales', 'purchase'],
	comment: ['sales', 'purchase'],
	freeChar: ['sales', 'purchase'],
	customer: ['sales'],
	receivablesAccount: ['sales'],
	supplier: ['purchase'],
	payablesAccount: ['purchase'],
	regime: ['journal'],
	account: ['bank', 'cash'],
	statementNumber: ['bank', 'cash'],
	startValue: ['bank', 'cash'],
};

export function registerTransactionTools(server: McpServer, context: ToolContext, write: boolean): void {
	registerReadTools(server, context);

	if (write) {
		registerWriteTools(server, context);
	}
}

function registerReadTools(server: McpServer, context: ToolContext): void {
	server.registerTool(
		'get-transaction',
		{
			title: 'Get transaction',
			description:
				'Read one transaction with all its lines: the total line, the detail lines and the VAT lines, its status (provisional or final), and for sales and purchase whether it is paid. Lines have an `id`: the total line of a sales, purchase, bank or cash transaction is 1. Use browse or finder-search to find day books and numbers.',
			inputSchema: z.object({ office: officeParameter, kind, dayBook, number: transactionNumber }),
			annotations: readOnly,
		},
		({ office, kind, dayBook, number }) =>
			run(context, async (context) =>
				jsonResult(
					withoutCompany((await resource(companyClient(context, office), kind).get(dayBook, number)) as object),
				),
			),
	);

	server.registerTool(
		'list-open-invoices',
		{
			title: 'List open invoices',
			description:
				'Open (unpaid or partly paid) sales and purchase invoices, with the outstanding amount: e.g. to see what a customer still owes, or which invoice a payment is for. Give `customer` or `supplier` (both filter on the relation code) to narrow it down; only `account` (e.g. `1300` receivables or `1600` payables) separates sales from purchase invoices. `debitCredit` is the opposite of the invoice: `credit` for a sales invoice, `debit` for a purchase invoice. It gives no day book or transaction number: find those with browse.',
			inputSchema: z.object({
				office: officeParameter,
				customer: dimension.optional().describe('Customer code, e.g. `1000`.'),
				supplier: dimension.optional().describe('Supplier code, e.g. `2000`.'),
				account: dimension
					.optional()
					.describe('Accounts receivable (e.g. `1300`) or payable (e.g. `1600`) account: only that kind of invoice.'),
				pattern: z
					.string()
					.optional()
					.describe('Search in relation code, name, outstanding amount and invoice number; `*` matches anything.'),
				value: amount.optional().describe('Only invoices with this original amount.'),
				openValue: amount.optional().describe('Only invoices with this outstanding amount.'),
				limit: z.number().int().min(1).max(1000).default(100),
				offset: z.number().int().min(0).default(0),
			}),
			annotations: readOnly,
		},
		({ office, customer, supplier, account, pattern, value, openValue, limit, offset }) =>
			run(context, async (context) => {
				if (customer !== undefined && supplier !== undefined) {
					throw new TypeError('Give a customer or a supplier, not both.');
				}

				const company = companyClient(context, office);
				let search = company.salesTransactions.openInvoices().limit(limit).offset(offset);

				if (customer !== undefined) {
					search = search.customer(customer);
				}

				if (supplier !== undefined) {
					search = search.supplier(supplier);
				}

				if (account !== undefined) {
					search = search.dim1(account);
				}

				if (pattern !== undefined) {
					search = search.pattern(pattern);
				}

				if (value !== undefined) {
					search = search.value(value);
				}

				if (openValue !== undefined) {
					search = search.openValue(openValue);
				}

				const page = await search.get();

				return jsonResult({ totalRows: page.totalRows, items: page.items.map(withoutCompany) });
			}),
	);

	server.registerTool(
		'get-reversal',
		{
			title: 'Get reversal',
			description:
				'Whether a journal transaction is reversed (tegenboeking): the reversed transaction Twinfield made for it, if any, and whether the reversal is in the next period. Read the reversed transaction with get-transaction, kind `journal`.',
			inputSchema: z.object({
				office: officeParameter,
				dayBook: dayBook.describe('Journal day book code, e.g. `MEMO`.'),
				number: transactionNumber,
			}),
			annotations: readOnly,
		},
		({ office, dayBook, number }) =>
			run(context, async (context) =>
				jsonResult(stripReferences(await companyClient(context, office).reversalTransactions.get(dayBook, number))),
			),
	);

	server.registerTool(
		'get-spread',
		{
			title: 'Get spread',
			description:
				'How a sales or purchase transaction is spread over periods (spreiding, e.g. a yearly invoice over 12 months): the intermediate balance sheet account, the periods (for the whole transaction or per detail line) and the journal transactions Twinfield made for it. `settings` is null when it is not spread.',
			inputSchema: z.object({
				office: officeParameter,
				dayBook: dayBook.describe('Sales or purchase day book code, e.g. `INK`.'),
				number: transactionNumber,
			}),
			annotations: readOnly,
		},
		({ office, dayBook, number }) =>
			run(context, async (context) =>
				jsonResult(stripReferences(await companyClient(context, office).spreadTransactions.get(dayBook, number))),
			),
	);

	server.registerTool(
		'list-deleted-transactions',
		{
			title: 'List deleted transactions',
			description:
				'Transactions that were deleted, newest first, with who deleted them, when and why. Filter on a day book and the days of deletion: without filters it can be thousands, without paging.',
			inputSchema: z.object({
				office: officeParameter,
				dayBook: z.string().min(1).optional().describe('Only this day book, e.g. `BNK`.'),
				from: date.optional().describe('First day of deletion, `yyyy-mm-dd`, included.'),
				to: date.optional().describe('Last day of deletion, `yyyy-mm-dd`, included.'),
			}),
			annotations: readOnly,
		},
		({ office, ...filter }) =>
			run(context, async (context) => {
				const deleted = await companyClient(context, office).deletedTransactions.list(filter);

				return jsonResult({ transactions: deleted.map(withoutCompany) });
			}),
	);
}

/** Leaves the company out of the transaction references of a reversal or spread. */
function stripReferences(value: object): Record<string, unknown> {
	return Object.fromEntries(
		Object.entries(value).map(([key, item]) => {
			if (Array.isArray(item)) {
				return [key, item.map((reference) => withoutCompany(reference as object))];
			}

			if (typeof item === 'object' && item !== null && 'company' in item) {
				return [key, withoutCompany(item)];
			}

			return [key, item];
		}),
	);
}

function registerWriteTools(server: McpServer, context: ToolContext): void {
	for (const kind of kinds) {
		const shape = shapes[kind];

		server.registerTool(
			`create-${kind}-transaction`,
			{
				title: `Create ${kind} transaction`,
				description: `${createDescriptions[kind]}

${saveRules}`,
				inputSchema: z.object({ office: officeParameter, dayBook, ...shape, final, ignoreWarnings }),
				// Irreversible: with `final` it posts, so a client must not approve it without asking.
				annotations: irreversible,
			},
			({ office, ignoreWarnings, ...input }: { office?: string | undefined; ignoreWarnings: boolean } & object) =>
				run(context, async (context) => {
					const company = companyClient(context, office);
					const values = { ...input, ...warnings(ignoreWarnings, kind) };

					return jsonResult(await createTransaction(company, kind, values));
				}),
		);
	}

	server.registerTool(
		'update-transaction',
		{
			title: 'Update transaction',
			description: `Change a provisional transaction. A value you leave out keeps its current value; \`lines\` and \`vatLines\` replace all lines: read them first with get-transaction and send them all back, changed. When \`lines\` are given without \`vatLines\`, the VAT lines are calculated again from the VAT codes and amounts of the lines. The fields mean the same as in the create tool of the kind, e.g. create-sales-transaction. A final transaction cannot be changed.

${saveRules}`,
			inputSchema: z.object({
				office: officeParameter,
				kind,
				dayBook,
				number: transactionNumber,
				...z.object(commonShape).partial().shape,
				period: period
					.optional()
					.describe(
						'Keeps its current value, also when you change the date: give it when the new date is in another period.',
					),
				description: z.string().max(40).optional().describe('Not journal: description of the total line.'),
				invoiceNumber: z.string().min(1).max(40).optional().describe('Sales and purchase.'),
				dueDate: date.optional().describe('Sales and purchase.'),
				paymentReference: z.string().max(50).optional().describe('Sales and purchase.'),
				creditNote: z.boolean().optional().describe('Sales and purchase.'),
				comment: z.string().max(255).optional().describe('Sales and purchase: comment of the total line.'),
				freeChar: freeChar.describe('Sales and purchase: of the total line.'),
				customer: dimension.optional().describe('Sales only.'),
				receivablesAccount: dimension.optional().describe('Sales only.'),
				supplier: dimension.optional().describe('Purchase only.'),
				payablesAccount: dimension.optional().describe('Purchase only.'),
				regime: shapes.journal.regime.describe('Journal only.'),
				account: dimension.optional().describe('Bank and cash only.'),
				statementNumber: z.number().int().min(0).optional().describe('Bank and cash only.'),
				startValue: signedAmount.optional().describe('Bank and cash only.'),
				lines: z
					.array(
						z.object({
							...lineFields,
							debitCredit: debitCredit
								.optional()
								.describe('Required for journal, bank and cash; sales and purchase: only for the other side.'),
						}),
					)
					.min(1)
					.optional(),
				final,
				ignoreWarnings,
			}),
			annotations: irreversible,
		},
		({ office, kind, dayBook, number, ignoreWarnings, final, ...changes }) =>
			run(context, async (context) => {
				for (const [field, value] of Object.entries(changes)) {
					const allowed = fieldKinds[field];

					if (value !== undefined && allowed !== undefined && !allowed.includes(kind)) {
						throw new TypeError(`\`${field}\` is not a field of a ${kind} transaction.`);
					}
				}

				if (kind !== 'sales' && kind !== 'purchase' && changes.lines?.some((line) => line.debitCredit === undefined)) {
					throw new TypeError(`Every line of a ${kind} transaction needs \`debitCredit\`.`);
				}

				const company = companyClient(context, office);
				const values = {
					...changes,
					// The SDK keeps the VAT lines it read, which would no longer fit new lines: let Twinfield calculate them.
					...(changes.lines !== undefined && changes.vatLines === undefined ? { vatLines: [] } : {}),
					...(final ? { final } : {}),
					...warnings(ignoreWarnings, kind),
				};

				return jsonResult(await updateTransaction(company, kind, dayBook, number, values));
			}),
	);

	server.registerTool(
		'post-transaction',
		{
			title: 'Post transaction',
			description: `Post a provisional transaction: it becomes final and can no longer be changed or deleted, only corrected with another transaction. Read it first with get-transaction and show the user what will be posted.

${writeRules}

${irreversibleRules}`,
			inputSchema: z.object({ office: officeParameter, kind, dayBook, number: transactionNumber }),
			annotations: irreversible,
		},
		({ office, kind, dayBook, number }) =>
			run(context, async (context) => {
				await resource(companyClient(context, office), kind).post(dayBook, number);

				return jsonResult({ dayBook, number, status: 'final' });
			}),
	);

	server.registerTool(
		'delete-transaction',
		{
			title: 'Delete transaction',
			description: `Delete a provisional transaction. A final transaction cannot be deleted: correct it with another transaction, or reverse a journal transaction with reverse-final-transaction. Deleted transactions show up in list-deleted-transactions, with the reason.

${writeRules}

${irreversibleRules}`,
			inputSchema: z.object({
				office: officeParameter,
				kind,
				dayBook,
				number: transactionNumber,
				reason: z.string().min(1).describe('Why it is deleted; Twinfield requires a reason and keeps it.'),
			}),
			annotations: irreversible,
		},
		({ office, kind, dayBook, number, reason }) =>
			run(context, async (context) => {
				await resource(companyClient(context, office), kind).delete(dayBook, number, reason);

				return jsonResult({ dayBook, number, deleted: true });
			}),
	);

	server.registerTool(
		'set-transaction-pay-status',
		{
			title: 'Set pay status of an invoice',
			description: `Keep a sales invoice out of the direct debit (collection) runs of Twinfield, or a purchase invoice out of the payment runs, or include it again. E.g. for an invoice under dispute.

${writeRules}`,
			inputSchema: z.object({
				office: officeParameter,
				kind: z.enum(['sales', 'purchase']),
				dayBook,
				number: transactionNumber,
				include: z
					.boolean()
					.describe('`true`: include in the collection or payment runs; `false`: exclude (pay status `N`).'),
			}),
			annotations: update,
		},
		({ office, kind, dayBook, number, include }) =>
			run(context, async (context) => {
				const company = companyClient(context, office);

				if (kind === 'sales') {
					await (include
						? company.salesTransactions.includeInCollection(dayBook, number)
						: company.salesTransactions.excludeFromCollection(dayBook, number));
				} else {
					await (include
						? company.purchaseTransactions.includeInPaymentRuns(dayBook, number)
						: company.purchaseTransactions.excludeFromPaymentRuns(dayBook, number));
				}

				return jsonResult({ dayBook, number, includedInRuns: include });
			}),
	);

	const journalOriginal = {
		office: officeParameter,
		dayBook: dayBook.describe('Journal day book code, e.g. `MEMO`.'),
		number: transactionNumber,
	};

	server.registerTool(
		'reverse-final-transaction',
		{
			title: 'Reverse final journal transaction',
			description: `Reverse a final journal transaction (tegenboeking): Twinfield makes a complete reverse of it in the reversal day book of the journal, posts it as final and links it to the original. Returns the reversed transaction. For a provisional transaction, use set-provisional-reversal.

${writeRules}

${irreversibleRules}`,
			inputSchema: z.object(journalOriginal),
			annotations: irreversible,
		},
		({ office, dayBook, number }) =>
			run(context, async (context) =>
				jsonResult(
					withoutCompany(await companyClient(context, office).reversalTransactions.postFinal(dayBook, number)),
				),
			),
	);

	server.registerTool(
		'set-provisional-reversal',
		{
			title: 'Set reversal of provisional journal transaction',
			description: `Mark a provisional journal transaction to be reversed, e.g. an accrual that has to be undone in the next period. Twinfield saves the reversal settings; the reversed transaction is made when the transaction is posted. Undo it with undo-reversal.

${writeRules}`,
			inputSchema: z.object(journalOriginal),
			annotations: update,
		},
		({ office, dayBook, number }) =>
			run(context, async (context) =>
				jsonResult(
					stripReferences(await companyClient(context, office).reversalTransactions.postProvisional(dayBook, number)),
				),
			),
	);

	server.registerTool(
		'undo-reversal',
		{
			title: 'Undo reversal',
			description: `Remove the reversal settings of a provisional journal transaction, set with set-provisional-reversal.

${writeRules}`,
			inputSchema: z.object(journalOriginal),
			annotations: update,
		},
		({ office, dayBook, number }) =>
			run(context, async (context) => {
				await companyClient(context, office).reversalTransactions.undo(dayBook, number);

				return jsonResult({ dayBook, number, reversal: null });
			}),
	);

	const spreadInput = {
		office: officeParameter,
		dayBook: dayBook.describe('Sales or purchase day book code, e.g. `INK`.'),
		number: transactionNumber,
		intermediateAccount: dimension.describe(
			'Balance sheet account the amounts are moved to in the period of the transaction and spread from, e.g. `2500`.',
		),
		startPeriod: period.optional().describe('`yyyy/pp`: first period, for all detail lines. Not with `lines`.'),
		endPeriod: period.optional().describe('`yyyy/pp`: last period, for all detail lines. Not with `lines`.'),
		lines: z
			.array(
				z.object({
					lineId: z.number().int().min(1).describe('ID of the detail line (see get-transaction).'),
					startPeriod: period,
					endPeriod: period,
				}),
			)
			.min(1)
			.optional()
			.describe('Periods per detail line instead; lines left out are not spread.'),
	};

	for (const [status, title, annotations] of [
		['final', 'Spread final transaction', irreversible],
		['provisional', 'Spread provisional transaction', update],
	] as const) {
		server.registerTool(
			`spread-${status}-transaction`,
			{
				title,
				description: `Spread a ${status} sales or purchase transaction over periods (spreiding), e.g. a yearly subscription over 12 months: Twinfield moves the amounts to the intermediate account and makes ${status} journal transactions that spread them over the periods. Give \`startPeriod\` and \`endPeriod\` for the whole transaction, or \`lines\` per detail line. When all periods are the period of the transaction, Twinfield removes the spread.${status === 'provisional' ? ' Undo it with undo-spread.' : ''}

${writeRules}${status === 'final' ? `\n\n${irreversibleRules}` : ''}`,
				inputSchema: z.object(spreadInput),
				annotations,
			},
			({ office, dayBook, number, intermediateAccount, startPeriod, endPeriod, lines }) =>
				run(context, async (context) => {
					let settings: Parameters<Twinfield['spreadTransactions']['postFinal']>[2];

					if (lines !== undefined) {
						if (startPeriod !== undefined || endPeriod !== undefined) {
							throw new TypeError('Give startPeriod and endPeriod, or lines, not both.');
						}

						settings = { intermediateAccount, lines };
					} else if (startPeriod !== undefined && endPeriod !== undefined) {
						settings = { intermediateAccount, startPeriod, endPeriod };
					} else {
						throw new TypeError('Give startPeriod and endPeriod, or lines.');
					}

					const spreads = companyClient(context, office).spreadTransactions;
					const spread =
						status === 'final'
							? await spreads.postFinal(dayBook, number, settings)
							: await spreads.postProvisional(dayBook, number, settings);

					return jsonResult(stripReferences(spread));
				}),
		);
	}

	server.registerTool(
		'undo-spread',
		{
			title: 'Undo spread',
			description: `Remove the spread of a provisional sales or purchase transaction: the spread transactions, the settings and the link.

${writeRules}`,
			inputSchema: z.object({
				office: officeParameter,
				dayBook: dayBook.describe('Sales or purchase day book code, e.g. `INK`.'),
				number: transactionNumber,
			}),
			annotations: update,
		},
		({ office, dayBook, number }) =>
			run(context, async (context) => {
				await companyClient(context, office).spreadTransactions.undo(dayBook, number);

				return jsonResult({ dayBook, number, spread: null });
			}),
	);

	const blockedLine = {
		office: officeParameter,
		dayBook,
		number: transactionNumber,
		line: z.number().int().min(1).describe('Line ID in the transaction; 1 is the total line of an invoice.'),
	};

	server.registerTool(
		'register-blocked-value',
		{
			title: 'Register blocked value',
			description: `Block part of the amount of a transaction line, usually of a purchase invoice, so it is not paid (geblokkeerd bedrag), e.g. while a delivery is disputed. Twinfield cannot read blocked values back through the API.

${writeRules}`,
			inputSchema: z.object({ ...blockedLine, value: amount.describe('The blocked amount, e.g. `2000.00`.') }),
			annotations: update,
		},
		({ office, dayBook, number, line, value }) =>
			run(context, async (context) => {
				await companyClient(context, office).transactionBlockedValues.register(dayBook, number, line, value);

				return jsonResult({ dayBook, number, line, blockedValue: value });
			}),
	);

	server.registerTool(
		'unregister-blocked-value',
		{
			title: 'Unregister blocked value',
			description: `Remove the blocked value of a transaction line, so the full amount can be paid again.

${writeRules}`,
			inputSchema: z.object(blockedLine),
			annotations: update,
		},
		({ office, dayBook, number, line }) =>
			run(context, async (context) => {
				await companyClient(context, office).transactionBlockedValues.unregister(dayBook, number, line);

				return jsonResult({ dayBook, number, line, blockedValue: null });
			}),
	);
}

// The schemas of each kind match the SDK input of that kind; the casts only join the five kinds in one code path.

function createTransaction(company: Twinfield, kind: Kind, input: object): Promise<unknown> {
	switch (kind) {
		case 'sales':
			return company.salesTransactions.create(input as Parameters<Twinfield['salesTransactions']['create']>[0]);
		case 'purchase':
			return company.purchaseTransactions.create(input as Parameters<Twinfield['purchaseTransactions']['create']>[0]);
		case 'journal':
			return company.journalTransactions.create(input as Parameters<Twinfield['journalTransactions']['create']>[0]);
		case 'bank':
			return company.bankTransactions.create(input as Parameters<Twinfield['bankTransactions']['create']>[0]);
		case 'cash':
			return company.cashTransactions.create(input as Parameters<Twinfield['cashTransactions']['create']>[0]);
	}
}

function updateTransaction(
	company: Twinfield,
	kind: Kind,
	dayBook: string,
	number: number,
	changes: object,
): Promise<unknown> {
	switch (kind) {
		case 'sales':
			return company.salesTransactions.update(
				dayBook,
				number,
				changes as Parameters<Twinfield['salesTransactions']['update']>[2],
			);
		case 'purchase':
			return company.purchaseTransactions.update(
				dayBook,
				number,
				changes as Parameters<Twinfield['purchaseTransactions']['update']>[2],
			);
		case 'journal':
			return company.journalTransactions.update(
				dayBook,
				number,
				changes as Parameters<Twinfield['journalTransactions']['update']>[2],
			);
		case 'bank':
			return company.bankTransactions.update(
				dayBook,
				number,
				changes as Parameters<Twinfield['bankTransactions']['update']>[2],
			);
		case 'cash':
			return company.cashTransactions.update(
				dayBook,
				number,
				changes as Parameters<Twinfield['cashTransactions']['update']>[2],
			);
	}
}
