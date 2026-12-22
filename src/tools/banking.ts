import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import type { BankStatement, ElectronicBankStatementImport, ProcessXmlMessage } from '@solvebeam/twinfield';
import { z } from 'zod';
import { companyClient, officeParameter, type ToolContext } from '../context.js';
import { jsonResult, run } from '../result.js';
import { readOnly } from './annotations.js';
import { code, dateTime, moment } from './shared.js';
import { amount, create, date, irreversible, irreversibleRules, signedAmount, update, writeRules } from './write.js';

const bookCode = code.describe('Code of the book (a day book), in capitals, e.g. `ING`.');

const includePosted = z
	.boolean()
	.default(true)
	.describe('Also give statements that are already posted. Automatically processed statements are posted right away.');

const searchFields = {
	office: officeParameter,
	pattern: z.string().default('*').describe('`*` matches anything, `?` one character, e.g. `ING*`.'),
	limit: z.number().int().min(1).max(1000).default(100),
	offset: z.number().int().min(0).default(0),
};

const optionalField = z.string().nullable().optional();

const bankAccount = z
	.object({
		name: optionalField.describe('The account holder, e.g. `Example B.V.`.'),
		number: optionalField.describe('The account number (BBAN).'),
		iban: optionalField.describe('E.g. `NL91ABNA0417164300`; must have a valid check digit.'),
		bic: optionalField.describe('E.g. `INGBNL2A`: 8 or 11 letters and digits.'),
		nbic: optionalField.describe('National bank identifier code.'),
		country: optionalField.describe('ISO country code, e.g. `NL`.'),
		referenceNumber: optionalField.describe('Reference number.'),
	})
	.describe('The bank account.');

function statementsResult(statements: BankStatement[]): CallToolResult {
	return jsonResult({ statements: statements.map(({ company: _company, ...statement }) => statement) });
}

function importResult(result: ElectronicBankStatementImport): Record<string, unknown> {
	if (result.status === 'created') {
		const { company: _company, ...statement } = result.statement;

		return { status: result.status, index: result.index, statement, warnings: messages(result.warnings) };
	}

	return {
		status: result.status,
		index: result.index,
		errors: messages(result.errors),
		warnings: messages(result.warnings),
	};
}

function messages(list: readonly ProcessXmlMessage[]): { type: string; path: string; text: string }[] {
	return list.map(({ type, path, text }) => ({ type, path, text }));
}

export function registerBankingTools(server: McpServer, context: ToolContext, write: boolean): void {
	server.registerTool(
		'list-bank-statements',
		{
			title: 'List bank statements',
			description:
				'Electronic bank statements dated in a period, with their lines (amount, other party, description, payment reference) and how Twinfield allocated each line: to a general ledger account, customer, supplier or the suspense account, with the matched invoices. `transactionNumber` is the bank transaction a statement is posted as; `null` while it is not posted. Twinfield has no paging: ask for a month or less at a time.',
			inputSchema: z.object({
				office: officeParameter,
				from: date.describe('First statement date, `yyyy-mm-dd`.'),
				to: date.describe('Last statement date, `yyyy-mm-dd` (included).'),
				includePosted,
			}),
			annotations: readOnly,
		},
		({ office, from, to, includePosted }) =>
			run(context, async (context) =>
				statementsResult(
					await companyClient(context, office).electronicBankStatements.list(from, to, { includePosted }),
				),
			),
	);

	server.registerTool(
		'list-bank-statements-by-creation-date',
		{
			title: 'List bank statements by creation date',
			description:
				'Electronic bank statements imported into Twinfield in a period, whatever their statement date, e.g. to find new statements since the last check. Same content as list-bank-statements. Give `from`, `to` or both; the order is not by date.',
			inputSchema: z.object({
				office: officeParameter,
				from: dateTime.optional().describe('`yyyy-mm-dd` (midnight) or `yyyy-mm-ddThh:mm:ss`.'),
				to: dateTime.optional().describe('`yyyy-mm-dd` (midnight) or `yyyy-mm-ddThh:mm:ss`.'),
				includePosted,
			}),
			annotations: readOnly,
		},
		({ office, from, to, includePosted }) =>
			run(context, async (context) =>
				statementsResult(
					await companyClient(context, office).electronicBankStatements.listByCreationDate(
						{ from, to },
						{ includePosted },
					),
				),
			),
	);

	server.registerTool(
		'list-psd2-bank-feeds',
		{
			title: 'List PSD2 bank feeds',
			description:
				'PSD2 bank feeds: the consent of a bank to send the transactions of a bank account to Twinfield, and when that consent expires. Use it e.g. to warn before a consent expires, so the account holder can renew it at the bank. Needs the REST API scopes of the login (`readBankAccounts`).',
			inputSchema: z.object({
				office: officeParameter,
				allCompanies: z
					.boolean()
					.default(false)
					.describe('The feeds of all companies the user has access to, not only of the office.'),
				pattern: z.string().optional().describe('Search pattern, e.g. `NL91*`.'),
				expiresFrom: moment.optional().describe('Only consents that expire on or after this moment.'),
				expiresTo: moment.optional().describe('Only consents that expire on or before this moment.'),
				orderBy: z.string().optional().describe('Field to sort by, e.g. `expiresOn`.'),
				ascending: z.boolean().default(true),
				limit: z.number().int().min(1).max(250).default(50),
				offset: z.number().int().min(0).default(0),
			}),
			annotations: readOnly,
		},
		({ office, allCompanies, pattern, expiresFrom, expiresTo, orderBy, ascending, limit, offset }) =>
			run(context, async (context) => {
				let search = companyClient(context, office).bankFeeds.psd2().limit(limit).offset(offset);

				if (allCompanies) {
					search = search.inAllCompanies();
				}

				if (pattern !== undefined) {
					search = search.pattern(pattern);
				}

				if (expiresFrom !== undefined || expiresTo !== undefined) {
					search = search.expiresBetween(expiresFrom ?? null, expiresTo ?? null);
				}

				if (orderBy !== undefined) {
					search = search.orderBy(orderBy, ascending);
				}

				return jsonResult(await search.get());
			}),
	);

	for (const kind of ['bank', 'cash'] as const) {
		const other = kind === 'bank' ? 'cash' : 'bank';

		server.registerTool(
			`search-${kind}-books`,
			{
				title: `Search ${kind} books`,
				description: `The ${kind} books of an office by code and name. ${kind === 'bank' ? 'Bank' : 'Cash'} books are day books; ${other} books are not included.`,
				inputSchema: z.object(searchFields),
				annotations: readOnly,
			},
			({ office, pattern, limit, offset }) =>
				run(context, async (context) => {
					const client = companyClient(context, office);
					const search = kind === 'bank' ? client.bankBooks.search(pattern) : client.cashBooks.search(pattern);
					const page = await search.limit(limit).offset(offset).get();

					return jsonResult({
						totalRows: page.totalRows,
						items: page.items.map(({ code, name }) => ({ code, name })),
					});
				}),
		);

		server.registerTool(
			`get-${kind}-book`,
			{
				title: `Get ${kind} book`,
				description:
					kind === 'bank'
						? 'A bank book: name, short name, general ledger account, the bank account (IBAN, BIC, holder) and whether automatic bank processing (statements, payments, direct debits) is on.'
						: 'A cash book: name, short name and general ledger account.',
				inputSchema: z.object({
					office: officeParameter,
					code: z.string().min(1).describe(`Code of the ${kind} book.`),
				}),
				annotations: readOnly,
			},
			({ office, code }) =>
				run(context, async (context) => {
					const client = companyClient(context, office);
					const { company: _company, ...book } =
						kind === 'bank' ? await client.bankBooks.get(code) : await client.cashBooks.get(code);

					return jsonResult(book);
				}),
		);
	}

	if (!write) {
		return;
	}

	server.registerTool(
		'import-bank-statements',
		{
			title: 'Import bank statements',
			description: `Import electronic bank statements as the bank reports them, e.g. from a bank export, and let Twinfield allocate the lines to customers, suppliers or accounts. Twinfield finds the bank book by \`iban\`, \`account\` or \`bankBook\`: give exactly one per statement. With automatic processing on, Twinfield may post the statement right away. Use create-bank-transaction instead to book a statement by hand.

Each statement gets a status: \`created\` (with what Twinfield allocated, and its warnings) or \`failed\` (with the errors and warnings). When one fails, the others are still imported: show the user which ones failed and why. Twinfield refuses a statement it already has unless \`importDuplicate\` is true.

${writeRules}

A statement can't be changed or deleted after it is imported. ${irreversibleRules}`,
			inputSchema: z.object({
				office: officeParameter,
				importDuplicate: z
					.boolean()
					.default(false)
					.describe('Also import a statement Twinfield already has. Only when the user asks for it.'),
				statements: z
					.array(
						z.object({
							iban: z.string().min(1).optional().describe('The IBAN of the bank book, e.g. `NL91ABNA0417164300`.'),
							account: z.string().min(1).optional().describe('The account number (BBAN) of the bank book.'),
							bankBook: z.string().min(1).optional().describe('The code of the bank book, e.g. `BNK`.'),
							date: date.optional().describe('Statement date, `yyyy-mm-dd`. Without it, today.'),
							currency: z
								.string()
								.regex(/^[A-Z]{3}$/, 'Use a currency code in capitals, e.g. EUR.')
								.optional()
								.describe('Without it, the currency of the bank book.'),
							number: z
								.number()
								.int()
								.min(1)
								.optional()
								.describe('Statement number. Without it, the last number plus one.'),
							startValue: signedAmount
								.optional()
								.describe('Opening balance. Without it, the closing balance of the previous statement.'),
							closeValue: signedAmount
								.optional()
								.describe('Closing balance. With both balances, the lines must add up.'),
							sortCode: z.string().min(1).optional().describe('Required when the bank has a clearing code.'),
							lines: z
								.array(
									z.object({
										debitCredit: z
											.enum(['debit', 'credit'])
											.describe('`credit`: money received by the bank; `debit`: money paid by the bank.'),
										value: amount.describe('More than zero, e.g. `151.00`.'),
										description: z.string().max(500).optional(),
										type: z.string().max(4).optional().describe('Transaction type code of the bank, e.g. `N100`.'),
										reference: z.string().max(40).optional().describe('For own use.'),
										contraIban: z.string().optional().describe('IBAN of the other party; not with `contraAccount`.'),
										contraAccount: z
											.string()
											.optional()
											.describe('Account number (BBAN) of the other party; not with `contraIban`.'),
										contraName: z.string().optional().describe('Holder of `contraAccount`; only with `contraAccount`.'),
										endToEndId: z.string().optional().describe('The payment reference.'),
										returnReason: z.string().optional().describe('The drop-out code.'),
									}),
								)
								.min(1),
						}),
					)
					.min(1),
			}),
			annotations: irreversible,
		},
		({ office, importDuplicate, statements }) =>
			run(context, async (context) => {
				const results = await companyClient(context, office).electronicBankStatements.createMany(statements, {
					importDuplicate,
				});

				return jsonResult({ results: results.map(importResult) });
			}),
	);

	const bookFields = {
		office: officeParameter,
		code: bookCode,
		name: z.string().min(1),
		shortName: z.string().optional(),
	};

	server.registerTool(
		'create-bank-book',
		{
			title: 'Create bank book',
			description: `Add a bank book (a day book for bank transactions) with its bank account. Check first with search-bank-books whether the code is free. Twinfield has no way to delete a bank book.

${writeRules}`,
			inputSchema: z.object({
				...bookFields,
				generalLedgerAccount: z.string().optional().describe('The balance sheet account of the bank, e.g. `1100`.'),
				bankAccount: bankAccount.optional().describe('The bank account; leave out the fields that are not known.'),
			}),
			annotations: create,
		},
		({ office, ...input }) =>
			run(context, async (context) => {
				const { company: _company, ...book } = await companyClient(context, office).bankBooks.create(input);

				return jsonResult(book);
			}),
	);

	server.registerTool(
		'create-cash-book',
		{
			title: 'Create cash book',
			description: `Add a cash book (a day book for cash transactions). Check first with search-cash-books whether the code is free. Twinfield has no way to delete a cash book.

${writeRules}`,
			inputSchema: z.object({
				...bookFields,
				generalLedgerAccount: z.string().optional().describe('The balance sheet account of the cash, e.g. `1000`.'),
			}),
			annotations: create,
		},
		({ office, ...input }) =>
			run(context, async (context) => {
				const { company: _company, ...book } = await companyClient(context, office).cashBooks.create(input);

				return jsonResult(book);
			}),
	);

	for (const kind of ['bank', 'cash'] as const) {
		server.registerTool(
			`update-${kind}-book`,
			{
				title: `Update ${kind} book`,
				description: `Change the name, short name or general ledger account of a ${kind} book. Only what you give changes.${kind === 'bank' ? ' To change the bank account, use change-bank-book-bank-account.' : ''}

${writeRules}`,
				inputSchema: z.object({
					office: officeParameter,
					code: z.string().min(1).describe(`Code of the ${kind} book.`),
					name: z.string().min(1).optional(),
					shortName: z.string().nullable().optional().describe('`null` removes it.'),
					generalLedgerAccount: z
						.string()
						.nullable()
						.optional()
						.describe(
							`The balance sheet account of the ${kind}; \`null\` removes it. Twinfield refuses to change it once the book is used.`,
						),
				}),
				annotations: update,
			},
			({ office, code, ...changes }) =>
				run(context, async (context) => {
					const client = companyClient(context, office);
					const { company: _company, ...book } =
						kind === 'bank'
							? await client.bankBooks.update(code, changes)
							: await client.cashBooks.update(code, changes);

					return jsonResult(book);
				}),
		);
	}

	server.registerTool(
		'change-bank-book-bank-account',
		{
			title: 'Change bank book bank account',
			description: `Change the bank account (IBAN, BIC, account holder, …) of a bank book. Payment and direct debit files use this account, so a wrong IBAN sends money to the wrong place.

- \`replace: false\` (default): only the fields you give change; \`null\` removes a field.
- \`replace: true\`: the account becomes exactly what you give; fields left out are removed.

Twinfield refuses a new account number once the bank book is used.

${writeRules}

${irreversibleRules}`,
			inputSchema: z.object({
				office: officeParameter,
				code: z.string().min(1).describe('Code of the bank book.'),
				bankAccount: bankAccount.describe(
					'With `replace: false`, a field left out keeps its value and `null` removes it. With `replace: true`, the account becomes exactly this: a field left out is removed.',
				),
				replace: z.boolean().default(false),
			}),
			annotations: irreversible,
		},
		({ office, code, bankAccount, replace }) =>
			run(context, async (context) => {
				const bankBooks = companyClient(context, office).bankBooks;

				if (replace) {
					await bankBooks.changeBankAccount(code, bankAccount);
				}

				const { company: _company, ...book } = replace
					? await bankBooks.get(code)
					: await bankBooks.update(code, { bankAccount });

				return jsonResult(book);
			}),
	);
}
