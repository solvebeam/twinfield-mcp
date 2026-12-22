import type { McpServer } from '@modelcontextprotocol/server';
import {
	type Article,
	type ArticleChanges,
	type ArticleInput,
	type ArticleResource,
	type RestFile,
	type SalesArticleInput,
	type SalesArticleResource,
	type SalesInvoiceChanges,
	type SalesInvoiceInput,
	type SalesInvoiceResource,
	type SubArticleInput,
	salesArticleInput,
	salesInvoiceInput,
	subArticleInput,
} from '@solvebeam/twinfield';
import { z } from 'zod';
import { companyClient, officeParameter, type ToolContext } from '../context.js';
import { jsonResult, run } from '../result.js';
import { readOnly } from './annotations.js';
import { definedOnly, fileType, guid, withoutCompany } from './shared.js';
import {
	amount,
	create,
	date,
	ignoreWarnings,
	irreversible,
	irreversibleRules,
	period,
	update,
	writeRules,
} from './write.js';

const restScopes = 'Needs the REST API scopes of the login (`readArticles`, and `writeArticles` to change them).';

const classicArticles =
	'These are the articles of the classic invoicing module, which the lines of sales invoices use; not the sales articles of the REST API (search-sales-articles).';

const restArticles =
	'Sales articles of the REST API are a separate list from the articles of the classic invoicing module (search-articles), which the lines of sales invoices use.';

function page<T extends object, R extends { items: T[] }>(
	result: R & { items: T[] },
): Omit<R, 'items'> & { items: Omit<T, 'company' | 'organisation'>[] } {
	return { ...result, items: result.items.map(withoutCompany) };
}

const limit = z.number().int().min(1).max(1000).default(100).describe('Results per page.');
const offset = z.number().int().min(0).default(0).describe('Number of results to skip, for the next page.');

const invoiceNumber = z.number().int().min(1).describe('The invoice number, e.g. `1001`.');
const invoiceType = z.string().min(1).describe('Invoice type code, e.g. `FACTUUR`; see list-invoice-types.');

const quantity = z
	.string()
	.regex(/^-?\d+(\.\d+)?$/)
	.describe('E.g. `2` or `1.5`; negative for a credit line. Default 1.');

const invoiceLine = z.object({
	article: z
		.string()
		.min(1)
		.describe(
			'Article code (search-articles); `0` for a one-off line with its own description and price, `-` for a line with only text.',
		),
	subArticle: z.string().optional().describe('Sub-article code (list-sub-articles), when the article has several.'),
	quantity: quantity.optional(),
	units: z.number().int().min(1).optional().describe('Number of units per quantity.'),
	unitPriceExcl: amount
		.optional()
		.describe('Price per unit without VAT, when it differs from the article and the article allows it.'),
	unitPriceInc: amount
		.optional()
		.describe('Price per unit with VAT, for an invoice type with prices including VAT. Not with `unitPriceExcl`.'),
	vatCode: z.string().optional().describe('E.g. `VH`.'),
	allowDiscountOrPremium: z.boolean().optional().describe('Whether discounts and premiums apply to this line.'),
	description: z.string().max(110).optional().describe('Only for article `0` and `-`.'),
	performance: z
		.object({
			type: z.enum(['goods', 'services']),
			date: date.optional().describe('`yyyy-mm-dd`. Only for services.'),
		})
		.optional()
		.describe('Required with an ICT VAT code (intra-community supplies).'),
	freeText1: z.string().max(36).optional().describe('Free text field 1 of the invoice type.'),
	freeText2: z.string().max(36).optional().describe('Free text field 2 of the invoice type.'),
	freeText3: z.string().max(36).optional().describe('Free text field 3 of the invoice type.'),
	dim1: z.string().optional().describe('Revenue account for article `0`, when the invoice type allows it.'),
});

const invoiceLineWithId = invoiceLine.extend({
	id: z
		.number()
		.int()
		.min(1)
		.optional()
		.describe('ID of an existing line (get-sales-invoice), to change it; leave out for a new line.'),
});

const invoiceHeader = {
	invoiceDate: date.optional().describe('`yyyy-mm-dd`. Without it, today.'),
	dueDate: date.optional().describe('`yyyy-mm-dd`. Without it, from the payment term of the customer.'),
	period: period.optional().describe('Period, `yyyy/pp`. Without it, Twinfield derives it from the invoice date.'),
	performanceDate: date
		.optional()
		.describe('`yyyy-mm-dd`. Only when the invoice type asks for it, e.g. for services with an ICT VAT code.'),
	bank: z.string().optional().describe('Bank book code the customer pays to, e.g. `BNK`.'),
	currency: z.string().length(3).optional(),
	paymentMethod: z
		.enum(['cash', 'bank', 'cheque', 'cashOnDelivery', 'documentsAgainstAcceptance'])
		.optional()
		.describe('Without it, the default of the customer.'),
	invoiceAddressNumber: z.number().int().min(1).optional().describe('Number of the address of the customer to use.'),
	deliveryAddressNumber: z.number().int().min(1).optional().describe('Number of the delivery address of the customer.'),
	headerText: z.string().optional(),
	footerText: z.string().optional(),
};

const newInvoice = {
	invoiceType,
	customer: z.string().min(1).describe('Customer code, e.g. `1000`.'),
	...invoiceHeader,
	lines: z.array(invoiceLine).min(1),
};

const status = z
	.enum(['concept', 'final'])
	.default('concept')
	.describe(
		'`concept` (default): a person can still change it. `final`: Twinfield books the sales transaction at once and the invoice can no longer be changed or deleted. Only `final` when the user explicitly asked for it.',
	);

function warnings(ignore: boolean): Partial<SalesInvoiceInput> {
	return ignore ? { raiseWarning: false, periodRaiseWarning: false } : {};
}

const subArticle = z.object({
	code: z
		.string()
		.min(1)
		.max(16)
		.optional()
		.describe('E.g. `BIKE.L`. Leave out only for an article with one sub-article.'),
	name: z.string().min(1).max(80),
	shortName: z.string().max(20).optional(),
	units: z.number().int().min(1).optional().describe('Units per quantity. Default 1.'),
	unitPriceExcl: amount
		.optional()
		.describe('Price without VAT; for a discount or premium with a percentage, the percentage.'),
	unitPriceInc: amount.optional().describe('Price with VAT. Set one of the prices; Twinfield calculates the other.'),
	generalLedgerAccount: z.string().min(1).max(16).describe('Revenue account, e.g. `8000`.'),
	costCenter: z.string().max(16).optional(),
	freeText3: z.string().max(40).optional(),
});

const articleSettings = {
	name: z.string().min(1).max(40),
	shortName: z.string().max(20).optional(),
	unitNameSingular: z.string().max(20).optional().describe('E.g. `Piece`.'),
	unitNamePlural: z.string().max(20).optional().describe('E.g. `Pieces`.'),
	vatCode: z.string().optional().describe('Default VAT code, e.g. `VH`.'),
	allowChangeVatCode: z.boolean().optional().describe('The VAT code may be changed on the invoice line.'),
	performanceType: z.enum(['goods', 'services']).optional().describe('For ICT VAT codes.'),
	allowChangePerformanceType: z.boolean().optional(),
	percentage: z
		.boolean()
		.optional()
		.describe('Only for a discount or premium: the price is a percentage instead of an amount.'),
	allowDiscountOrPremium: z.boolean().optional(),
	allowChangeUnitPrice: z.boolean().optional().describe('The price may be changed on the invoice line.'),
	allowDecimalQuantity: z.boolean().optional().describe('The quantity on the invoice line may have decimals.'),
};

const unitPrice = z
	.string()
	.regex(/^\d+(\.\d{1,4})?$/, 'Use a price of 0 or more with a point and at most 4 decimals, e.g. 825.00.');

const salesArticleFields = {
	code: z.string().optional().describe('Article code; empty for none.'),
	netPrice: unitPrice.optional().describe('Price without VAT, at most four decimals. Not together with `grossPrice`.'),
	grossPrice: unitPrice.optional().describe('Price with VAT. Twinfield calculates the other price with the VAT code.'),
	revenueTypeId: guid.optional().describe('GUID of the revenue type; without it, the default of the company.'),
	costCenterId: guid.optional().describe('GUID of the cost center.'),
	translations: z
		.record(z.string().regex(/^[a-z]{2}-[A-Z]{2}$/), z.string().min(1))
		.optional()
		.describe('Name per culture, e.g. `{"en-GB": "Bike"}`; see list-sales-article-cultures.'),
};

/** A REST file as JSON: CSV as text, XLSX as base64. */
function fileResult(file: RestFile, type: 'csv' | 'xlsx'): Record<string, string> {
	const { fileName, contentType, contents } = file;

	return type === 'csv'
		? { fileName, contentType, text: new TextDecoder().decode(contents) }
		: { fileName, contentType, base64: Buffer.from(contents).toString('base64') };
}

/** A sub-article to add, or the values to change of an existing one. */
const subArticleChange = subArticle.extend({
	name: subArticle.shape.name.optional().describe('Required for a new sub-article.'),
	generalLedgerAccount: subArticle.shape.generalLedgerAccount
		.optional()
		.describe('Revenue account, e.g. `8000`. Required for a new sub-article.'),
});

type SubArticleChange = z.infer<typeof subArticleChange>;

/**
 * The sub-articles to save, each merged with the stored one with the same code. The SDK sends a sub-article whole,
 * so a value left out would reset the units to 1 and clear the short name, cost center, free text and other price.
 *
 * @throws TypeError For a new sub-article without name or revenue account.
 */
function mergeSubArticles(current: Article, changes: readonly SubArticleChange[]): SubArticleInput[] {
	return changes.map((change) => {
		const values = definedOnly(change);
		const stored = current.subArticles.find((item) => (item.code ?? '') === (change.code ?? ''));

		if (stored === undefined) {
			const { name, generalLedgerAccount } = values;

			if (name === undefined || generalLedgerAccount === undefined) {
				throw new TypeError(
					`Article ${current.code} has no sub-article ${change.code ?? 'without code'}: give the name and generalLedgerAccount of the new sub-article.`,
				);
			}

			return { ...values, name, generalLedgerAccount };
		}

		const { status: _, ...base } = subArticleInput(stored);
		// A new price replaces the stored price of the other kind: Twinfield calculates that one again.
		const price =
			values.unitPriceExcl !== undefined
				? { unitPriceInc: null }
				: values.unitPriceInc !== undefined
					? { unitPriceExcl: null }
					: {};

		return { ...base, ...price, ...values };
	});
}

export function registerInvoiceTools(server: McpServer, context: ToolContext, write: boolean): void {
	registerSalesInvoiceTools(server, context, write);
	registerArticleTools(server, context, write);
	registerSalesArticleTools(server, context, write);
}

function registerSalesInvoiceTools(server: McpServer, context: ToolContext, write: boolean): void {
	const invoices = (context: ToolContext, office: string | undefined): SalesInvoiceResource =>
		companyClient(context, office).salesInvoices;

	server.registerTool(
		'list-invoice-types',
		{
			title: 'List invoice types',
			description:
				'The invoice types of the classic invoicing module (Finder type `INV`), e.g. `FACTUUR`. A sales invoice has a type, which sets its layout, numbering, prices with or without VAT and free text fields.',
			inputSchema: z.object({
				office: officeParameter,
				pattern: z.string().default('*').describe('`*` matches anything, `?` one character, on code and name.'),
				limit,
				offset,
			}),
			annotations: readOnly,
		},
		({ office, pattern, limit, offset }) =>
			run(context, async (context) =>
				jsonResult(page(await invoices(context, office).invoiceTypes(pattern).limit(limit).offset(offset).get())),
			),
	);

	server.registerTool(
		'get-sales-invoice',
		{
			title: 'Get sales invoice',
			description:
				'Read a sales invoice of the classic invoicing module: header, lines with their IDs, totals, VAT per code and, for a final invoice, the sales transaction Twinfield booked. Status `concept` can still be changed; `final` is booked.',
			inputSchema: z.object({ office: officeParameter, invoiceType, invoiceNumber }),
			annotations: readOnly,
		},
		({ office, invoiceType, invoiceNumber }) =>
			run(context, async (context) =>
				jsonResult(withoutCompany(await invoices(context, office).get(invoiceType, invoiceNumber))),
			),
	);

	server.registerTool(
		'get-sales-invoice-transaction',
		{
			title: 'Get sales invoice transaction',
			description:
				'The sales transaction (e.g. day book `VRK`) Twinfield booked for a final sales invoice, with its lines and matching status. A concept invoice has none yet.',
			inputSchema: z.object({ office: officeParameter, invoiceType, invoiceNumber }),
			annotations: readOnly,
		},
		({ office, invoiceType, invoiceNumber }) =>
			run(context, async (context) => {
				const resource = invoices(context, office);
				const invoice = await resource.get(invoiceType, invoiceNumber);

				return jsonResult(withoutCompany(await resource.salesTransaction(invoice)));
			}),
	);

	server.registerTool(
		'calculate-sales-invoice',
		{
			title: 'Calculate sales invoice',
			description:
				'Let Twinfield check and calculate a sales invoice without saving anything: the lines with their amounts, the totals and the VAT per code. Use it to show the user the totals before create-sales-invoice.',
			inputSchema: z.object({ office: officeParameter, ...newInvoice }),
			annotations: readOnly,
		},
		({ office, ...input }) =>
			run(context, async (context) => jsonResult(await invoices(context, office).calculate(input))),
	);

	if (!write) {
		return;
	}

	server.registerTool(
		'create-sales-invoice',
		{
			title: 'Create sales invoice',
			description: `Make a sales invoice in the classic invoicing module of Twinfield; Twinfield gives it the next number of the invoice type. By default a concept, which can be changed with update-sales-invoice and made final with finalize-sales-invoice. With \`status: final\` Twinfield books the sales transaction at once. The API cannot delete an invoice.

Find the invoice types with list-invoice-types and the articles with search-articles. Use calculate-sales-invoice first to show the totals.

${writeRules}

With \`status: final\`: ${irreversibleRules}`,
			inputSchema: z.object({ office: officeParameter, ...newInvoice, status, ignoreWarnings }),
			// It can make the invoice final, which cannot be undone.
			annotations: irreversible,
		},
		({ office, ignoreWarnings, ...input }) =>
			run(context, async (context) =>
				jsonResult(withoutCompany(await invoices(context, office).create({ ...input, ...warnings(ignoreWarnings) }))),
			),
	);

	server.registerTool(
		'update-sales-invoice',
		{
			title: 'Update sales invoice',
			description: `Change a concept sales invoice. A value you leave out keeps its current value. \`lines\` replaces all lines: read the invoice with get-sales-invoice first and send every line to keep, with its \`id\`, article, sub-article, quantity, price and VAT code. Send \`description\` and \`dim1\` (the account code, not the object get-sales-invoice returns) only for article \`0\` and \`-\`: for other articles Twinfield takes them from the article, and refuses a description. A final invoice cannot be changed. This does not make the invoice final: use finalize-sales-invoice.

${writeRules}`,
			inputSchema: z.object({
				office: officeParameter,
				invoiceType,
				invoiceNumber,
				customer: z.string().min(1).optional().describe('Customer code, e.g. `1000`.'),
				...invoiceHeader,
				lines: z.array(invoiceLineWithId).min(1).optional().describe('Replaces all lines.'),
				ignoreWarnings,
			}),
			annotations: update,
		},
		({ office, invoiceType, invoiceNumber, ignoreWarnings, ...changes }) =>
			run(context, async (context) =>
				jsonResult(
					withoutCompany(
						await invoices(context, office).update(invoiceType, invoiceNumber, {
							...(definedOnly(changes) as SalesInvoiceChanges),
							...warnings(ignoreWarnings),
						}),
					),
				),
			),
	);

	server.registerTool(
		'finalize-sales-invoice',
		{
			title: 'Finalize sales invoice',
			description: `Make a concept sales invoice final: Twinfield books the sales transaction, and the invoice can no longer be changed or deleted. Show the user the invoice (get-sales-invoice) with its totals first.

${writeRules}

${irreversibleRules}`,
			inputSchema: z.object({ office: officeParameter, invoiceType, invoiceNumber, ignoreWarnings }),
			annotations: irreversible,
		},
		({ office, invoiceType, invoiceNumber, ignoreWarnings }) =>
			run(context, async (context) => {
				const resource = invoices(context, office);

				if (!ignoreWarnings) {
					return jsonResult(withoutCompany(await resource.finalize(invoiceType, invoiceNumber)));
				}

				// What finalize() does, without the warnings.
				const current = await resource.get(invoiceType, invoiceNumber);
				const final = await resource.save({ ...salesInvoiceInput(current), status: 'final', ...warnings(true) });

				return jsonResult(withoutCompany(final));
			}),
	);
}

function registerArticleTools(server: McpServer, context: ToolContext, write: boolean): void {
	const articles = (context: ToolContext, office: string | undefined): ArticleResource =>
		companyClient(context, office).articles;
	const code = z.string().min(1).max(16).describe('Article code, e.g. `BIKE`.');

	server.registerTool(
		'search-articles',
		{
			title: 'Search articles',
			description: `Find articles (items) by code and name (Finder type \`ART\`). ${classicArticles}`,
			inputSchema: z.object({
				office: officeParameter,
				pattern: z.string().default('*').describe('`*` matches anything, `?` one character.'),
				field: z.enum(['codeAndName', 'code', 'name']).default('codeAndName').describe('Where the pattern matches.'),
				vat: z
					.enum(['inclusive', 'exclusive'])
					.optional()
					.describe(
						'Only articles with prices including or excluding VAT. Twinfield then also returns its special items `-`, `0` and `T`.',
					),
				limit,
				offset,
			}),
			annotations: readOnly,
		},
		({ office, pattern, field, vat, limit, offset }) =>
			run(context, async (context) => {
				let search = articles(context, office).search(pattern).limit(limit).offset(offset);

				search = field === 'code' ? search.inCode() : field === 'name' ? search.inName() : search;

				if (vat !== undefined) {
					search = search.articleVat(vat);
				}

				return jsonResult(page(await search.get()));
			}),
	);

	server.registerTool(
		'list-sub-articles',
		{
			title: 'List sub-articles',
			description:
				'Code and name of the sub-articles of an article (Finder type `SAR`). An invoice line refers to an article and one of its sub-articles; the sub-article has the price and revenue account. Empty when the article does not exist.',
			inputSchema: z.object({ office: officeParameter, article: code }),
			annotations: readOnly,
		},
		({ office, article }) =>
			run(context, async (context) => {
				const items = (await articles(context, office).subArticles(article)).map(withoutCompany);

				return jsonResult({ items });
			}),
	);

	server.registerTool(
		'get-article',
		{
			title: 'Get article',
			description: `Read an article with its settings (VAT code, what may be changed on an invoice line) and its sub-articles with prices and revenue accounts. ${classicArticles}`,
			inputSchema: z.object({ office: officeParameter, code }),
			annotations: readOnly,
		},
		({ office, code }) =>
			run(context, async (context) => jsonResult(withoutCompany(await articles(context, office).get(code)))),
	);

	if (!write) {
		return;
	}

	server.registerTool(
		'create-article',
		{
			title: 'Create article',
			description: `Add an article for sales invoices, with at least one sub-article (the price and revenue account). Fails when the code is in use. ${classicArticles}

${writeRules}`,
			inputSchema: z.object({
				office: officeParameter,
				code,
				type: z
					.enum(['normal', 'discount', 'premium'])
					.default('normal')
					.describe('`discount` subtracts its price, `premium` adds it, as an amount or a percentage.'),
				...articleSettings,
				subArticles: z.array(subArticle).min(1).describe('With several sub-articles, each needs a code.'),
			}),
			annotations: create,
		},
		({ office, ...input }) =>
			run(context, async (context) =>
				jsonResult(withoutCompany(await articles(context, office).create(definedOnly(input) as ArticleInput))),
			),
	);

	server.registerTool(
		'update-article',
		{
			title: 'Update article',
			description: `Change an article. A value you leave out keeps its current value. \`subArticles\` adds sub-articles, or changes the one with the same code (and recovers it when deleted). For an existing sub-article a value you leave out keeps its current value too, and a new price excluding VAT replaces the price including VAT or the other way around. The sub-articles you leave out are kept. \`removeSubArticles\` deletes sub-articles by code; Twinfield keeps one an invoice uses.

${writeRules}`,
			inputSchema: z.object({
				office: officeParameter,
				code,
				...articleSettings,
				name: articleSettings.name.optional(),
				subArticles: z.array(subArticleChange).optional().describe('Sub-articles to add or change, by code.'),
				removeSubArticles: z
					.array(z.string())
					.optional()
					.describe('Codes of sub-articles to delete; an empty string for the one without code.'),
			}),
			annotations: update,
		},
		({ office, code, subArticles, removeSubArticles, ...changes }) =>
			run(context, async (context) => {
				const resource = articles(context, office);
				const merged = subArticles === undefined ? undefined : mergeSubArticles(await resource.get(code), subArticles);
				const article = await resource.update(code, {
					...(definedOnly(changes) as ArticleChanges),
					...(merged === undefined ? {} : { subArticles: merged }),
					...(removeSubArticles === undefined
						? {}
						: { removeSubArticles: removeSubArticles.map((item) => (item === '' ? null : item)) }),
				});

				return jsonResult(withoutCompany(article));
			}),
	);

	server.registerTool(
		'delete-article',
		{
			title: 'Delete article',
			description: `Delete an article. When an invoice uses it, Twinfield hides it instead; the result says \`deleted\` or \`hidden\`. activate-article brings it back.

${writeRules}

${irreversibleRules}`,
			inputSchema: z.object({ office: officeParameter, code }),
			annotations: irreversible,
		},
		({ office, code }) =>
			run(context, async (context) => jsonResult({ code, status: await articles(context, office).delete(code) })),
	);

	server.registerTool(
		'activate-article',
		{
			title: 'Activate article',
			description: `Make a deleted or hidden article active again, so invoices can use it.

${writeRules}`,
			inputSchema: z.object({ office: officeParameter, code }),
			annotations: update,
		},
		({ office, code }) =>
			run(context, async (context) => {
				await articles(context, office).activate(code);

				return jsonResult({ code, status: 'active' });
			}),
	);
}

function registerSalesArticleTools(server: McpServer, context: ToolContext, write: boolean): void {
	const salesArticles = (context: ToolContext, office: string | undefined): SalesArticleResource =>
		companyClient(context, office).salesArticles;
	const id = guid.describe('GUID of the sales article.');

	server.registerTool(
		'search-sales-articles',
		{
			title: 'Search sales articles',
			description: `Find sales articles (REST API): products and services with a price, VAT code and revenue type. ${restArticles} ${restScopes}`,
			inputSchema: z.object({
				office: officeParameter,
				pattern: z.string().default('*').describe('On code and name, e.g. `Bike*`.'),
				scope: z
					.enum(['anyTranslation', 'firstAvailableTranslation'])
					.optional()
					.describe('Which names the pattern matches: any translation, or the one of `culture`.'),
				culture: z.string().optional().describe('Match and sort on the names in this culture, e.g. `nl-NL`.'),
				vatCodeIds: z.array(guid).optional().describe('Only articles with one of these VAT codes (GUIDs).'),
				grossPriceFrom: unitPrice.optional(),
				grossPriceTo: unitPrice.optional(),
				orderBy: z.string().optional().describe('E.g. `name`, `code` or `netPrice`.'),
				ascending: z.boolean().default(true),
				limit: z.number().int().min(1).max(1000).default(50).describe('Results per page.'),
				offset,
			}),
			annotations: readOnly,
		},
		(input) =>
			run(context, async (context) => {
				let search = salesArticles(context, input.office).search(input.pattern).limit(input.limit).offset(input.offset);

				if (input.scope !== undefined) {
					search = search.scope(input.scope);
				}

				if (input.culture !== undefined) {
					search = search.inCulture(input.culture);
				}

				if (input.vatCodeIds !== undefined) {
					search = search.vatCodes(...input.vatCodeIds);
				}

				if (input.grossPriceFrom !== undefined || input.grossPriceTo !== undefined) {
					search = search.grossPriceBetween(input.grossPriceFrom ?? null, input.grossPriceTo ?? null);
				}

				if (input.orderBy !== undefined) {
					search = search.orderBy(input.orderBy, input.ascending);
				}

				const result = await search.get();

				return jsonResult({ ...result, items: result.items.map(withoutCompany) });
			}),
	);

	server.registerTool(
		'get-sales-article',
		{
			title: 'Get sales article',
			description: `Read a sales article (REST API) by its GUID, with its version for update-sales-article. ${restScopes}`,
			inputSchema: z.object({ office: officeParameter, id }),
			annotations: readOnly,
		},
		({ office, id }) =>
			run(context, async (context) => jsonResult(withoutCompany(await salesArticles(context, office).get(id)))),
	);

	server.registerTool(
		'list-sales-article-cultures',
		{
			title: 'List sales article cultures',
			description: `The cultures (languages) a sales article can have a name in, e.g. \`nl-NL\`, for \`translations\`. ${restScopes}`,
			inputSchema: z.object({ office: officeParameter }),
			annotations: readOnly,
		},
		({ office }) =>
			run(context, async (context) => jsonResult({ items: await salesArticles(context, office).cultures() })),
	);

	server.registerTool(
		'export-sales-articles',
		{
			title: 'Export sales articles',
			description: `All sales articles as a CSV file (returned as text) or XLSX file (returned as base64), with the columns of import-sales-articles. ${restScopes}`,
			inputSchema: z.object({ office: officeParameter, fileType }),
			annotations: readOnly,
		},
		({ office, fileType }) =>
			run(context, async (context) =>
				jsonResult(fileResult(await salesArticles(context, office).export(fileType), fileType)),
			),
	);

	if (!write) {
		return;
	}

	server.registerTool(
		'create-sales-article',
		{
			title: 'Create sales article',
			description: `Add a sales article (REST API). Set the net or the gross price, not both. ${restArticles} ${restScopes}

${writeRules}`,
			inputSchema: z.object({
				office: officeParameter,
				name: z.string().min(1),
				vatCodeId: guid.describe('GUID of the VAT code, from the VAT code details.'),
				...salesArticleFields,
			}),
			annotations: create,
		},
		({ office, ...input }) =>
			run(context, async (context) =>
				jsonResult(
					withoutCompany(await salesArticles(context, office).create(definedOnly(input) as SalesArticleInput)),
				),
			),
	);

	server.registerTool(
		'update-sales-article',
		{
			title: 'Update sales article',
			description: `Change a sales article (REST API). A value you leave out keeps its current value; a net price replaces the gross price and the other way around. \`translations\` changes only the cultures you give; \`null\` removes the name in that culture. Fails when someone else changed the article in between. ${restScopes}

${writeRules}`,
			inputSchema: z.object({
				office: officeParameter,
				id,
				name: z.string().min(1).optional(),
				vatCodeId: guid.optional().describe('GUID of the VAT code.'),
				...salesArticleFields,
				translations: z
					.record(z.string().regex(/^[a-z]{2}-[A-Z]{2}$/), z.string().min(1).nullable())
					.optional()
					.describe('Names per culture to set, e.g. `{"en-GB": "Bike"}`; `null` removes one. The others are kept.'),
			}),
			annotations: update,
		},
		({ office, id, translations, ...changes }) =>
			run(context, async (context) => {
				const resource = salesArticles(context, office);
				const current = await resource.get(id);
				const values = definedOnly(changes);
				const names: Record<string, string> = { ...current.translations };

				for (const [culture, name] of Object.entries(translations ?? {})) {
					if (name === null) {
						delete names[culture];
					} else {
						names[culture] = name;
					}
				}

				// What update() of the SDK does, with the translations merged; saved with the version it read.
				const input: SalesArticleInput = {
					...salesArticleInput(current),
					...values,
					...(values.grossPrice === undefined ? {} : { netPrice: null }),
					translations: names,
				};

				return jsonResult(withoutCompany(await resource.save(input)));
			}),
	);

	server.registerTool(
		'delete-sales-article',
		{
			title: 'Delete sales article',
			description: `Delete a sales article (REST API). Pass the \`version\` you read with get-sales-article, so it fails when someone changed it since. ${restScopes}

${writeRules}

${irreversibleRules}`,
			inputSchema: z.object({
				office: officeParameter,
				id,
				version: z.number().int().optional().describe('The version you read; without it, whatever the version.'),
			}),
			annotations: irreversible,
		},
		({ office, id, version }) =>
			run(context, async (context) => {
				await salesArticles(context, office).delete(id, version);

				return jsonResult({ id, deleted: true });
			}),
	);

	server.registerTool(
		'import-sales-articles',
		{
			title: 'Import sales articles',
			description: `Create or update sales articles from a CSV or XLSX file with the columns of export-sales-articles: \`Name\`, \`Code\`, \`NetPrice\`, \`GrossPrice\`, \`VatCode\`, \`RevenueTypeCode\`, \`CostCenterCode\` and \`ArticleId\` (empty for a new article). Returns the result per row. ${restScopes}

${writeRules}`,
			inputSchema: z.object({
				office: officeParameter,
				fileType,
				contents: z.string().min(1).describe('The CSV as text, or the XLSX file as base64.'),
			}),
			// Rows without ArticleId add an article every time.
			annotations: { ...update, idempotentHint: false },
		},
		({ office, fileType, contents }) =>
			run(context, async (context) => {
				const file = fileType === 'csv' ? contents : new Uint8Array(Buffer.from(contents, 'base64'));

				return jsonResult({ rows: await salesArticles(context, office).import(file, fileType) });
			}),
	);
}
