import type { McpServer } from '@modelcontextprotocol/server';
import {
	type DeclarationSummary,
	type VatCodeChanges,
	type VatCodeInput,
	vatCodeInput,
	withNewVatPercentage,
} from '@solvebeam/twinfield';
import { z } from 'zod';
import { companyClient, officeParameter, type ToolContext } from '../context.js';
import { jsonResult, run, textResult } from '../result.js';
import { readOnly } from './annotations.js';
import { dateTime, moment, code as sharedCode, withoutCompany } from './shared.js';
import { create, date, irreversible, irreversibleRules, update, writeRules } from './write.js';

const restScopes = 'Needs the REST API scopes of the login.';

const vatCodeType = z
	.enum(['purchase', 'sales'])
	.describe('`sales` for VAT on sales, `purchase` for VAT on purchases.');

const code = sharedCode.describe('Code of the VAT code, e.g. `VH`.');

const percentageValue = z
	.string()
	.regex(/^\d{1,3}(\.\d{1,9})?$/, 'Use 0 to 100 with a point, e.g. `21` or `5.5`.')
	.describe('The VAT rate in percent, 0 to 100, e.g. `21` or `5.5`.');

const accountInput = z.object({
	generalLedgerAccount: z
		.string()
		.regex(/^[A-Z0-9_+-]{1,16}$/)
		.describe('Code of the general ledger account the VAT is posted on, e.g. `1530`.'),
	lineType: z
		.enum(['vat', 'detail'])
		.optional()
		.describe(
			'`vat` (default) for the line with the VAT amount, `detail` for the line with the base amount (turnover).',
		),
	share: z
		.string()
		.regex(/^-?\d{1,3}(\.\d{1,9})?$/)
		.optional()
		.describe('Share of the VAT posted on this account, -100 to 100; default `100`. Negative for reverse charge.'),
	vatGroup: z
		.object({
			country: z.string().min(1).describe('E.g. `NL`.'),
			group: z.string().min(1).describe('The box of the VAT return, e.g. `NL1A`.'),
		})
		.optional()
		.describe('The box of the VAT return the amount goes to. Leave out for none.'),
});

const percentageInput = z.object({
	from: date.describe('First day the percentage applies, yyyy-mm-dd.'),
	percentage: percentageValue,
	name: z.string().max(40).optional().describe('Default the name of the VAT code.'),
	shortName: z.string().max(20).optional(),
	accounts: z.array(accountInput).min(1).describe('At least one: where the VAT (and turnover) is posted.'),
});

const percentages = z
	.array(percentageInput)
	.min(1)
	.describe(
		'All percentages (rates over time), each date once. Twinfield replaces the percentages with the ones you send, so send the old ones too.',
	);

const documentId = z.number().int().min(1).describe('The document ID of the return, from list-vat-returns.');

function declaration({
	company,
	...summary
}: DeclarationSummary): Omit<DeclarationSummary, 'company'> & { office: string } {
	return { ...summary, office: company.code };
}

export function registerVatTools(server: McpServer, context: ToolContext, write: boolean): void {
	server.registerTool(
		'search-vat-codes',
		{
			title: 'Search VAT codes',
			description:
				'Find VAT codes (btw-codes) by code or name: code and name only. Use get-vat-code for the rates and the accounts the VAT is posted on.',
			inputSchema: z.object({
				office: officeParameter,
				pattern: z.string().default('*').describe('`*` matches anything, `?` one character, e.g. `V*`.'),
				field: z.enum(['codeAndName', 'code', 'name']).default('codeAndName').describe('Where the pattern matches.'),
				vatType: vatCodeType.optional().describe('Only sales or only purchase VAT codes.'),
				modifiedSince: dateTime
					.optional()
					.describe('Only VAT codes changed since, yyyy-mm-dd or yyyy-mm-ddThh:mm:ss in the local time of Twinfield.'),
				allOffices: z
					.boolean()
					.default(false)
					.describe('Search in all offices of the user; every result then has its office.'),
				limit: z.number().int().min(1).max(1000).default(100),
				offset: z.number().int().min(0).default(0),
			}),
			annotations: readOnly,
		},
		({ office, pattern, field, vatType, modifiedSince, allOffices, limit, offset }) =>
			run(context, async (context) => {
				let search = companyClient(context, office).vatCodes.search(pattern).limit(limit).offset(offset);

				search = field === 'code' ? search.inCode() : field === 'name' ? search.inName() : search;

				if (vatType !== undefined) {
					search = search.vatType(vatType);
				}

				if (modifiedSince !== undefined) {
					search = search.modifiedSince(modifiedSince);
				}

				if (allOffices) {
					search = search.inAllCompanies();
				}

				const { totalRows, items } = await search.get();

				return jsonResult({
					totalRows,
					items: items.map(({ company, ...item }) => (allOffices ? { ...item, office: company.code } : item)),
				});
			}),
	);

	server.registerTool(
		'get-vat-code',
		{
			title: 'Get VAT code',
			description:
				'A VAT code with its percentages over time: from which date which rate applies, and on which general ledger accounts and VAT return boxes (VAT groups) the VAT and the turnover are posted. The percentage with the latest `from` on or before a date applies.',
			inputSchema: z.object({ office: officeParameter, code: z.string().min(1).describe('E.g. `VH`.') }),
			annotations: readOnly,
		},
		({ office, code }) =>
			run(context, async (context) =>
				jsonResult(withoutCompany(await companyClient(context, office).vatCodes.get(code))),
			),
	);

	server.registerTool(
		'search-vat-code-details',
		{
			title: 'Search VAT codes (REST)',
			description: `VAT codes of the REST API with everything: GUIDs, rates with their allocation rules (accounts and VAT groups by GUID), translations and invoice texts. Use search-vat-codes and get-vat-code for the usual codes. ${restScopes}`,
			inputSchema: z.object({
				office: officeParameter,
				pattern: z.string().default('*').describe('On code and name, e.g. `V*`.'),
				type: vatCodeType.optional(),
				orderBy: z.enum(['code', 'name', 'type']).optional(),
				descending: z.boolean().default(false),
				limit: z.number().int().min(1).max(250).default(50),
				offset: z.number().int().min(0).default(0),
			}),
			annotations: readOnly,
		},
		({ office, pattern, type, orderBy, descending, limit, offset }) =>
			run(context, async (context) => {
				let search = companyClient(context, office).vatCodes.searchDetails(pattern).limit(limit).offset(offset);

				if (type !== undefined) {
					search = search.type(type);
				}

				if (orderBy === 'code') {
					search = search.orderByCode(!descending);
				} else if (orderBy === 'name') {
					search = search.orderByName(!descending);
				} else if (orderBy === 'type') {
					search = search.orderByType(!descending);
				}

				const page = await search.get();

				return jsonResult({ ...page, items: page.items.map(withoutCompany) });
			}),
	);

	server.registerTool(
		'get-vat-code-details',
		{
			title: 'Get VAT code (REST)',
			description: `A VAT code of the REST API by its GUID, e.g. the \`uid\` of get-vat-code: rates, allocation rules, translations and invoice texts. ${restScopes}`,
			inputSchema: z.object({ office: officeParameter, id: z.guid().describe('GUID of the VAT code.') }),
			annotations: readOnly,
		},
		({ office, id }) =>
			run(context, async (context) =>
				jsonResult(withoutCompany(await companyClient(context, office).vatCodes.getDetails(id))),
			),
	);

	server.registerTool(
		'list-vat-returns',
		{
			title: 'List VAT returns',
			description:
				'The VAT returns (btw-aangiftes), ICT returns (opgaaf ICP), yearly supplementary returns (suppleties) and tax group returns (fiscale eenheid) of an office, oldest first, with their document ID, type, period and status. With `allOffices` those of every office the user has access to. Use get-vat-return for the contents.',
			inputSchema: z.object({
				office: officeParameter,
				allOffices: z.boolean().default(false).describe('The returns of all offices of the organisation.'),
				year: z.number().int().min(1).max(9999).optional().describe('Only the returns of this year.'),
				modifiedSince: moment.optional().describe('Only the returns created or changed since this moment.'),
				all: z
					.boolean()
					.default(false)
					.describe(
						'All returns at once, without paging; `year`, `modifiedSince`, `limit` and `offset` are then ignored.',
					),
				limit: z.number().int().min(1).max(1000).default(100),
				offset: z.number().int().min(0).default(0),
			}),
			annotations: readOnly,
		},
		({ office, allOffices, year, modifiedSince, all, limit, offset }) =>
			run(context, async (context) => {
				const declarations = companyClient(context, office).declarations;
				const options = { year, modifiedSince, limit, offset };
				const list = all
					? await (allOffices ? declarations.allForOrganisation() : declarations.all())
					: await (allOffices ? declarations.listForOrganisation(options) : declarations.list(options));

				return jsonResult({ returns: list.map(declaration) });
			}),
	);

	server.registerTool(
		'count-vat-returns',
		{
			title: 'Count VAT returns',
			description: 'The number of VAT, ICT and tax group returns of an office.',
			inputSchema: z.object({ office: officeParameter }),
			annotations: readOnly,
		},
		({ office }) =>
			run(context, async (context) => jsonResult({ count: await companyClient(context, office).declarations.count() })),
	);

	server.registerTool(
		'get-vat-return',
		{
			title: 'Get VAT return',
			description: `The contents of a return as sent to the tax authorities (Belastingdienst), as an XML document.

- \`kind\`: \`vat\` for a VAT return (VATTURNOVER) or yearly supplementary return (YEARLYSUPPLETION), \`ict\` for an ICT return (VATICT), \`taxGroup\` for a tax group return (TAXGROUP, TXGRPYRSP). Take it from the \`type\` in list-vat-returns.
- \`format\`: \`xbrl\` (default) as filed, or \`xml\`, Twinfield's older format (AangifteOmzetbelasting, OpgaafICP).`,
			inputSchema: z.object({
				office: officeParameter,
				id: documentId,
				kind: z.enum(['vat', 'ict', 'taxGroup']),
				format: z.enum(['xbrl', 'xml']).default('xbrl'),
				messageId: z
					.boolean()
					.default(false)
					.describe('XBRL only: fill in the message reference (MessageReferenceSupplierVAT or ICT).'),
			}),
			annotations: readOnly,
		},
		({ office, id, kind, format, messageId }) =>
			run(context, async (context) => {
				const declarations = companyClient(context, office).declarations;
				const documents = {
					vat: { xbrl: () => declarations.vatReturnXbrl(id, messageId), xml: () => declarations.vatReturnXml(id) },
					ict: { xbrl: () => declarations.ictReturnXbrl(id, messageId), xml: () => declarations.ictReturnXml(id) },
					taxGroup: {
						xbrl: () => declarations.taxGroupVatReturnXbrl(id, messageId),
						xml: () => declarations.taxGroupVatReturnXml(id),
					},
				};

				return textResult(await documents[kind][format]());
			}),
	);

	server.registerTool(
		'get-vat-return-payment-reference',
		{
			title: 'Get VAT return payment reference',
			description:
				'The payment reference (betalingskenmerk) to pay the VAT of a return with, e.g. `7222629111601270+`; `null` when Twinfield has none, e.g. for a yearly supplementary VAT return (YEARLYSUPPLETION). `kind` `vat` for a VAT return (VATTURNOVER, YEARLYSUPPLETION), `taxGroup` for a tax group return (TAXGROUP). Twinfield refuses (InvalidDocumentType) an ICT return (VATICT) and a yearly supplementary tax group return (TXGRPYRSP): those have no payment reference.',
			inputSchema: z.object({
				office: officeParameter,
				id: documentId,
				kind: z.enum(['vat', 'taxGroup']).default('vat'),
			}),
			annotations: readOnly,
		},
		({ office, id, kind }) =>
			run(context, async (context) => {
				const declarations = companyClient(context, office).declarations;
				const paymentReference =
					kind === 'vat'
						? await declarations.vatReturnPaymentReference(id)
						: await declarations.taxGroupVatReturnPaymentReference(id);

				return jsonResult({ id, paymentReference });
			}),
	);

	if (!write) {
		return;
	}

	server.registerTool(
		'create-vat-code',
		{
			title: 'Create VAT code',
			description: `Add a VAT code with its percentages. Fails when the code exists; use update-vat-code then. Look at an existing VAT code with get-vat-code for the accounts and VAT groups to use.

${writeRules}`,
			inputSchema: z.object({
				office: officeParameter,
				code,
				name: z.string().min(1).max(40),
				shortName: z.string().max(20).optional(),
				type: vatCodeType,
				percentages,
			}),
			annotations: create,
		},
		({ office, ...vatCode }) =>
			run(context, async (context) =>
				jsonResult(withoutCompany(await companyClient(context, office).vatCodes.create(vatCode))),
			),
	);

	server.registerTool(
		'update-vat-code',
		{
			title: 'Update VAT code',
			description: `Change a VAT code. Give only what changes; \`percentages\` replaces all percentages, so send the existing ones too. For only a new rate from a date, use add-vat-percentage.

Read the VAT code first, and show the user the old and the new values. Changing the accounts or rates changes how VAT is posted from then on.

${writeRules}`,
			inputSchema: z.object({
				office: officeParameter,
				code: z.string().min(1).describe('Code of the VAT code.'),
				name: z.string().min(1).max(40).optional(),
				shortName: z.string().max(20).optional(),
				type: vatCodeType.optional(),
				percentages: percentages.optional(),
			}),
			annotations: update,
		},
		({ office, code, ...changes }) =>
			run(context, async (context) => {
				const defined = Object.fromEntries(
					Object.entries(changes).filter(([, value]) => value !== undefined),
				) as VatCodeChanges;

				return jsonResult(withoutCompany(await companyClient(context, office).vatCodes.update(code, defined)));
			}),
	);

	server.registerTool(
		'add-vat-percentage',
		{
			title: 'Add VAT percentage',
			description: `Give a VAT code a new rate from a date on, e.g. 22% from 2027-01-01. The accounts and VAT groups, and the names you leave out, are copied from the percentage before that date; a percentage on the same date is replaced. Saves the whole VAT code.

${writeRules}`,
			inputSchema: z.object({
				office: officeParameter,
				code: z.string().min(1).describe('Code of the VAT code.'),
				from: date.describe('First day of the new rate, yyyy-mm-dd.'),
				percentage: percentageValue,
				name: z.string().min(1).max(40).optional().describe('Default the name of the previous percentage.'),
				shortName: z.string().max(20).optional().describe('Default the short name of the previous percentage.'),
			}),
			annotations: update,
		},
		({ office, code, from, percentage, name, shortName }) =>
			run(context, async (context) => {
				const vatCodes = companyClient(context, office).vatCodes;
				const input: VatCodeInput = withNewVatPercentage(vatCodeInput(await vatCodes.get(code)), {
					from,
					percentage,
					name,
					...(shortName === undefined ? {} : { shortName }),
				});

				return jsonResult(withoutCompany(await vatCodes.save(input)));
			}),
	);

	server.registerTool(
		'delete-vat-code',
		{
			title: 'Delete VAT code',
			description: `Delete a VAT code. When it is in use, Twinfield hides it instead: the result says \`deleted\` or \`hidden\`. activate-vat-code makes it active again.

${writeRules}

${irreversibleRules}`,
			inputSchema: z.object({ office: officeParameter, code: z.string().min(1).describe('Code of the VAT code.') }),
			annotations: irreversible,
		},
		({ office, code }) =>
			run(context, async (context) =>
				jsonResult({ code, result: await companyClient(context, office).vatCodes.delete(code) }),
			),
	);

	server.registerTool(
		'activate-vat-code',
		{
			title: 'Activate VAT code',
			description: `Make a deleted or hidden VAT code active again.

${writeRules}`,
			inputSchema: z.object({ office: officeParameter, code: z.string().min(1).describe('Code of the VAT code.') }),
			annotations: update,
		},
		({ office, code }) =>
			run(context, async (context) => {
				await companyClient(context, office).vatCodes.activate(code);

				return jsonResult({ code, status: 'active' });
			}),
	);

	server.registerTool(
		'set-vat-return-status',
		{
			title: 'Set VAT return status',
			description: `Record what happened to a return at the tax authorities: \`sent\` (filed), \`approved\` or \`rejected\` (with the reason). This only changes the status in Twinfield; it does not file anything. Twinfield refuses a change that is not possible from the current status.

${writeRules}

${irreversibleRules}`,
			inputSchema: z.object({
				office: officeParameter,
				id: documentId,
				status: z.enum(['sent', 'approved', 'rejected']),
				reason: z
					.string()
					.trim()
					.min(1)
					.optional()
					.describe('Why the tax authorities rejected it. Required for `rejected`.'),
			}),
			annotations: irreversible,
		},
		({ office, id, status, reason }) =>
			run(context, async (context) => {
				const declarations = companyClient(context, office).declarations;

				if (status === 'sent') {
					await declarations.setToSent(id);
				} else if (status === 'approved') {
					await declarations.setToApproved(id);
				} else {
					if (reason === undefined) {
						throw new TypeError('Give the reason why the return is rejected.');
					}

					await declarations.setToRejected(id, reason);
				}

				return jsonResult({ id, status });
			}),
	);
}
