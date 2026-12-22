import type { McpServer } from '@modelcontextprotocol/server';
import type {
	AssetMethodResource,
	ClassicFixedAssetResource,
	FixedAssetResource,
	FixedAssetStatus,
} from '@solvebeam/twinfield';
import { z } from 'zod';
import { companyClient, officeParameter, type ToolContext } from '../context.js';
import { jsonResult, run } from '../result.js';
import { readOnly } from './annotations.js';
import { searchPage } from './ledger.js';
import { dateTime, definedOnly, withoutCompany } from './shared.js';
import { amount, create, date, irreversible, irreversibleRules, period, update, writeRules } from './write.js';

const searchFields = {
	pattern: z
		.string()
		.min(1)
		.default('*')
		.describe('`*` matches any characters, `?` one character, e.g. `6*` or `*van*`.'),
	searchIn: z.enum(['codeAndName', 'code', 'name']).default('codeAndName').describe('Where the pattern must match.'),
	limit: z.number().int().min(1).max(1000).default(100).describe('The maximum number of results.'),
	offset: z.number().int().min(0).default(0).describe('The number of results to skip, for the next page.'),
};

const restPage = {
	limit: z.number().int().min(1).max(1000).default(100).describe('The maximum number of results.'),
	offset: z.number().int().min(0).default(0).describe('The number of results to skip, for the next page.'),
};

const restScopes = 'Needs the REST API scopes of the login (`readFixedAssets`).';

const modules =
	'Twinfield has two fixed assets modules that share no data: the classic one (dimension type `AST`, asset methods) and the new one (REST API, classes and groups). Use the tools of the module the office uses.';

const percentage = z.string().regex(/^\d{1,3}(\.\d+)?$/, 'Use a percentage with a point, e.g. 12.5.');

const freeText = z.string().nullable().optional();

const classicFixedAssetFields = {
	costCenter: z.string().min(1).optional().describe('Cost center (dimension 2) of the asset, e.g. `00000`.'),
	vatCode: z.string().nullable().optional().describe('Default VAT code, e.g. `IH`; `null` for none.'),
	method: z
		.string()
		.min(1)
		.optional()
		.describe(
			'Asset method code, e.g. `5YLIN`: how and on which accounts the asset is depreciated. See search-asset-methods.',
		),
	residualValue: amount.optional().describe('Value at the end of the depreciation, e.g. `2500.00`.'),
	stopValue: amount.optional().describe('Book value at which depreciation stops, e.g. `0.00`.'),
	depreciateFrom: period.nullable().optional().describe('First period of depreciation, `yyyy/pp`.'),
	purchaseDate: date.nullable().optional().describe('`yyyy-mm-dd`.'),
	freeTexts: z
		.object({ 1: freeText, 2: freeText, 3: freeText, 4: freeText, 5: freeText })
		.optional()
		.describe(
			'Free text fields 1 to 5 by number, e.g. `{ "1": "VIN 123" }`; the asset method labels them. `null` or `""` clears one.',
		),
	periods: z
		.number()
		.int()
		.min(1)
		.nullable()
		.optional()
		.describe('Number of periods over which the asset is depreciated, e.g. `60`; else the one of the asset method.'),
	percentage: percentage.nullable().optional().describe('Depreciation percentage per year, 0 to 100, e.g. `12.5`.'),
	lastDepreciation: period
		.nullable()
		.optional()
		.describe('Period of the last depreciation, e.g. for an asset depreciated before it was added to Twinfield.'),
	groups: z.array(z.string().min(1)).optional().describe('Dimension group codes. Replaces all; `[]` removes them.'),
};

const account = z.string().nullable().optional();

const assetMethodFields = {
	shortName: z.string().nullable().optional(),
	calculation: z
		.discriminatedUnion('method', [
			z.object({ method: z.literal('none') }),
			z.object({ method: z.literal('linear'), periods: z.number().int().min(1).describe('E.g. `60`.') }),
			z.object({
				method: z.enum(['linearPercentage', 'reducingBalance']),
				percentage: percentage.describe('Above 0 and at most 100, e.g. `20` or `12.5`.'),
			}),
		])
		.optional()
		.describe(
			'How assets are depreciated: `none`, `linear` the same amount every period over a number of periods, `linearPercentage` the same amount every period as a percentage of the purchase value per year, `reducingBalance` a percentage of the remaining book value per year.',
		),
	depreciationStart: z
		.enum(['fromReconciliation', 'fromPurchaseDate'])
		.optional()
		.describe(
			'From when assets are depreciated: as of the revaluation date, or in retrospect back to the purchase date.',
		),
	balanceAccounts: z
		.object({
			purchaseValueGroup: account.describe('Dimension group of the purchase value accounts.'),
			purchaseValue: account,
			depreciationGroup: account.describe('Dimension group of the depreciation accounts.'),
			depreciation: account.describe('Cumulative depreciation.'),
			assetsToActivate: account,
			reconciliation: account.describe('Revaluation of the purchase value.'),
			toBeInvoiced: account.describe('Disposal value to be invoiced.'),
		})
		.optional()
		.describe('Balance sheet account codes (or dimension group codes); `null` removes one.'),
	profitLossAccounts: z
		.object({
			depreciation: account.describe('Depreciation costs.'),
			sales: account.describe('Disposal result.'),
			reconciliation: account.describe('Revaluation reserve.'),
		})
		.optional()
		.describe('Profit and loss account codes; `null` removes one.'),
	freeTexts: z
		.array(
			z.object({
				id: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5)]),
				label: z.string().nullable().describe('E.g. `Serial number`; `null` clears the field.'),
				type: z.enum(['text', 'amount']).optional().describe('Default `text`.'),
			}),
		)
		.optional()
		.describe('Labels and types of the free text fields of the assets with this method.'),
};

const fixedAssetStatuses = [
	'toBeActivated',
	'active',
	'inactive',
	'disposed',
	'deleted',
	'inactiveBySplit',
	'inactiveByReversedSplit',
	'notInUse',
	'inactiveByMerge',
	'inactiveByReversedMerge',
	'inactiveAnyReason',
	'inactiveByUndoSell',
] as const satisfies readonly FixedAssetStatus[];

const regime = z.enum(['generic', 'fiscal', 'commercial', 'economic']);

export function registerAssetTools(server: McpServer, context: ToolContext, write: boolean): void {
	registerClassicFixedAssetTools(server, context, write);
	registerAssetMethodTools(server, context, write);
	registerFixedAssetTools(server, context);
}

function registerClassicFixedAssetTools(server: McpServer, context: ToolContext, write: boolean): void {
	const assets = (context: ToolContext, office: string | undefined): ClassicFixedAssetResource =>
		companyClient(context, office).classicFixedAssets;
	const code = z.string().min(1).describe('Fixed asset code, e.g. `60010`.');

	server.registerTool(
		'search-classic-fixed-assets',
		{
			title: 'Search classic fixed assets',
			description: `Search the fixed assets of the classic module (dimension type \`AST\`) by code and name: the third dimension (\`dim3\`) of lines on investment accounts. ${modules}`,
			inputSchema: z.object({
				office: officeParameter,
				...searchFields,
				group: z.string().min(1).optional().describe('Only assets in this dimension group; wildcards are allowed.'),
				modifiedSince: dateTime
					.optional()
					.describe('Only assets changed on or after this moment, Twinfield local time.'),
			}),
			annotations: readOnly,
		},
		({ office, pattern, group, modifiedSince, ...page }) =>
			run(context, async (context) => {
				let search = assets(context, office).search(pattern);

				if (group !== undefined) {
					search = search.group(group);
				}

				if (modifiedSince !== undefined) {
					search = search.modifiedSince(modifiedSince);
				}

				return jsonResult(await searchPage(search, page));
			}),
	);

	server.registerTool(
		'get-classic-fixed-asset',
		{
			title: 'Get classic fixed asset',
			description:
				'A fixed asset of the classic module: cost center, asset method, depreciation settings and periods, purchase and sell date, free texts, the transaction lines linked to it, its status in its life (`assetStatus`: toBeActivated, active, inactive, sold) and which settings Twinfield has locked (`lockedFields`).',
			inputSchema: z.object({ office: officeParameter, code }),
			annotations: readOnly,
		},
		({ office, code }) =>
			run(context, async (context) => jsonResult(withoutCompany(await assets(context, office).get(code)))),
	);

	if (!write) {
		return;
	}

	server.registerTool(
		'create-classic-fixed-asset',
		{
			title: 'Create classic fixed asset',
			description: `Add a fixed asset to the classic module. Without a code, Twinfield gives the next free one; with a code, fails when it exists. Settings you leave out get the default of the asset method. The asset becomes active when a purchase transaction is booked with its code as dimension 3; the status and sell date cannot be set.

${writeRules}`,
			inputSchema: z.object({
				office: officeParameter,
				code: z.string().min(1).optional().describe('Leave it out to get the next free code.'),
				name: z.string().min(1).max(80),
				...classicFixedAssetFields,
			}),
			annotations: create,
		},
		({ office, ...asset }) =>
			run(context, async (context) =>
				jsonResult(
					withoutCompany(await assets(context, office).create({ ...asset, freeTexts: freeTexts(asset.freeTexts) })),
				),
			),
	);

	server.registerTool(
		'update-classic-fixed-asset',
		{
			title: 'Update classic fixed asset',
			description: `Change a fixed asset of the classic module. Give only what changes; only that is sent. Fails without sending anything when a change touches a setting Twinfield has locked (\`lockedFields\` of get-classic-fixed-asset), e.g. the first depreciation period of an active asset.

${writeRules}`,
			inputSchema: z.object({
				office: officeParameter,
				code,
				name: z.string().min(1).max(80).optional(),
				...classicFixedAssetFields,
			}),
			annotations: update,
		},
		({ office, code, ...changes }) =>
			run(context, async (context) =>
				jsonResult(
					withoutCompany(
						await assets(context, office).update(
							code,
							definedOnly({ ...changes, freeTexts: freeTexts(changes.freeTexts) }),
						),
					),
				),
			),
	);

	server.registerTool(
		'delete-classic-fixed-asset',
		{
			title: 'Delete classic fixed asset',
			description: `Delete a fixed asset of the classic module. When it is used in a transaction, Twinfield hides it instead: the result says \`deleted\` or \`hidden\`. activate-classic-fixed-asset brings it back.

${writeRules}

${irreversibleRules}`,
			inputSchema: z.object({ office: officeParameter, code }),
			annotations: irreversible,
		},
		({ office, code }) =>
			run(context, async (context) => jsonResult({ code, result: await assets(context, office).delete(code) })),
	);

	server.registerTool(
		'activate-classic-fixed-asset',
		{
			title: 'Activate classic fixed asset',
			description: `Make a deleted or hidden fixed asset of the classic module active again as a dimension. This does not start depreciation.

${writeRules}`,
			inputSchema: z.object({ office: officeParameter, code }),
			annotations: update,
		},
		({ office, code }) =>
			run(context, async (context) => {
				await assets(context, office).activate(code);

				return jsonResult({ code, status: 'active' });
			}),
	);
}

function registerAssetMethodTools(server: McpServer, context: ToolContext, write: boolean): void {
	const methods = (context: ToolContext, office: string | undefined): AssetMethodResource =>
		companyClient(context, office).classicAssetMethods;
	const code = z.string().min(1).describe('Asset method code, e.g. `5YLIN`.');

	server.registerTool(
		'search-asset-methods',
		{
			title: 'Search asset methods',
			description: `Search the asset methods of the classic fixed assets module by code and name: how fixed assets are depreciated and on which accounts. ${modules}`,
			inputSchema: z.object({ office: officeParameter, ...searchFields }),
			annotations: readOnly,
		},
		({ office, pattern, ...page }) =>
			run(context, async (context) => jsonResult(await searchPage(methods(context, office).search(pattern), page))),
	);

	server.registerTool(
		'get-asset-method',
		{
			title: 'Get asset method',
			description:
				'An asset method of the classic fixed assets module: calculation method, periods or percentage, when depreciation starts, the balance sheet and profit and loss accounts, and the labels of the free text fields of its assets.',
			inputSchema: z.object({ office: officeParameter, code }),
			annotations: readOnly,
		},
		({ office, code }) =>
			run(context, async (context) => jsonResult(withoutCompany(await methods(context, office).get(code)))),
	);

	if (!write) {
		return;
	}

	server.registerTool(
		'create-asset-method',
		{
			title: 'Create asset method',
			description: `Add an asset method to the classic fixed assets module. Fails when the code exists. Accounts and free text fields you leave out are not set; without \`calculation\` and \`depreciationStart\` Twinfield uses its defaults.

${writeRules}`,
			inputSchema: z.object({ office: officeParameter, code, name: z.string().min(1), ...assetMethodFields }),
			annotations: create,
		},
		({ office, ...method }) =>
			run(context, async (context) => jsonResult(withoutCompany(await methods(context, office).create(method)))),
	);

	server.registerTool(
		'update-asset-method',
		{
			title: 'Update asset method',
			description: `Change an asset method of the classic fixed assets module. Give only what changes; accounts and free text fields merge per account and field, \`null\` removes one. The change applies to the assets that use the method.

${writeRules}`,
			inputSchema: z.object({
				office: officeParameter,
				code,
				name: z.string().min(1).optional(),
				...assetMethodFields,
			}),
			annotations: update,
		},
		({ office, code, ...changes }) =>
			run(context, async (context) =>
				jsonResult(withoutCompany(await methods(context, office).update(code, definedOnly(changes)))),
			),
	);

	server.registerTool(
		'delete-asset-method',
		{
			title: 'Delete asset method',
			description: `Delete an asset method. When fixed assets use it, Twinfield hides it instead: the result says \`deleted\` or \`hidden\`. activate-asset-method brings it back.

${writeRules}

${irreversibleRules}`,
			inputSchema: z.object({ office: officeParameter, code }),
			annotations: irreversible,
		},
		({ office, code }) =>
			run(context, async (context) => jsonResult({ code, result: await methods(context, office).delete(code) })),
	);

	server.registerTool(
		'activate-asset-method',
		{
			title: 'Activate asset method',
			description: `Make a deleted or hidden asset method active again.

${writeRules}`,
			inputSchema: z.object({ office: officeParameter, code }),
			annotations: update,
		},
		({ office, code }) =>
			run(context, async (context) => {
				await methods(context, office).activate(code);

				return jsonResult({ code, status: 'active' });
			}),
	);
}

function registerFixedAssetTools(server: McpServer, context: ToolContext): void {
	const fixedAssets = (context: ToolContext, office: string | undefined): FixedAssetResource =>
		companyClient(context, office).fixedAssets;
	const guid = (what: string): z.ZodString => z.string().min(1).describe(`GUID of the ${what}.`);
	const dateOrOpen = date.optional();

	server.registerTool(
		'search-fixed-assets',
		{
			title: 'Search fixed assets',
			description: `Search the fixed assets of the new fixed assets module, with their GUID, status and values. ${modules} ${restScopes}`,
			inputSchema: z.object({
				office: officeParameter,
				pattern: z.string().min(1).default('*').describe('On code and description, e.g. `60*`.'),
				status: z.enum(fixedAssetStatuses).optional().describe('`inactiveAnyReason` for all inactive assets.'),
				regime: regime.optional().describe('The values (book value, …) in this regime.'),
				classId: z.string().min(1).optional().describe('GUID of a class, see list-fixed-asset-classes.'),
				groupId: z.string().min(1).optional().describe('GUID of a group, see list-fixed-asset-groups.'),
				locationId: z.string().min(1).optional().describe('GUID of a location.'),
				typeId: z.string().min(1).optional().describe('GUID of a type.'),
				taxReason: z.string().min(1).optional(),
				asOf: period.optional().describe('Class, group and location as they were in this period, `yyyy/pp`.'),
				firstUsedFrom: dateOrOpen,
				firstUsedTo: dateOrOpen,
				investedFrom: dateOrOpen,
				investedTo: dateOrOpen,
				amountFrom: amount.optional(),
				amountTo: amount.optional(),
				orderBy: z.string().min(1).optional().describe('A field of the results, e.g. `code` or `description`.'),
				ascending: z.boolean().default(true),
				...restPage,
			}),
			annotations: readOnly,
		},
		(input) =>
			run(context, async (context) => {
				let search = fixedAssets(context, input.office).search(input.pattern).limit(input.limit).offset(input.offset);

				if (input.status !== undefined) {
					search = search.status(input.status);
				}

				if (input.regime !== undefined) {
					search = search.regime(input.regime);
				}

				if (input.classId !== undefined) {
					search = search.inClass(input.classId);
				}

				if (input.groupId !== undefined) {
					search = search.inGroup(input.groupId);
				}

				if (input.locationId !== undefined) {
					search = search.atLocation(input.locationId);
				}

				if (input.typeId !== undefined) {
					search = search.ofType(input.typeId);
				}

				if (input.taxReason !== undefined) {
					search = search.taxReason(input.taxReason);
				}

				if (input.asOf !== undefined) {
					search = search.asOf(input.asOf);
				}

				if (input.firstUsedFrom !== undefined || input.firstUsedTo !== undefined) {
					search = search.firstUsedBetween(input.firstUsedFrom ?? null, input.firstUsedTo ?? null);
				}

				if (input.investedFrom !== undefined || input.investedTo !== undefined) {
					search = search.investedBetween(input.investedFrom ?? null, input.investedTo ?? null);
				}

				if (input.amountFrom !== undefined || input.amountTo !== undefined) {
					search = search.amountBetween(input.amountFrom ?? null, input.amountTo ?? null);
				}

				if (input.orderBy !== undefined) {
					search = search.orderBy(input.orderBy, input.ascending);
				}

				const page = await search.get();

				return jsonResult({ ...page, items: page.items.map(withoutCompany) });
			}),
	);

	server.registerTool(
		'get-fixed-asset',
		{
			title: 'Get fixed asset',
			description: `A fixed asset of the new fixed assets module by its GUID, with all fields: class, group, purchase value, depreciation per regime, partners and links. With \`actions\`, also its history (created, activated, depreciated, …) with the transactions each action posted. ${restScopes}`,
			inputSchema: z.object({
				office: officeParameter,
				id: guid('asset'),
				actions: z.boolean().default(false).describe('Also the history of the asset, oldest first.'),
			}),
			annotations: readOnly,
		},
		({ office, id, actions }) =>
			run(context, async (context) => {
				const resource = fixedAssets(context, office);
				const asset = withoutCompany(await resource.get(id));

				return jsonResult(actions ? { ...asset, actions: await resource.actions(id) } : asset);
			}),
	);

	server.registerTool(
		'list-fixed-asset-classes',
		{
			title: 'List fixed asset classes',
			description: `The classes of the new fixed assets module, with their default depreciation method and lifetime. ${restScopes}`,
			inputSchema: z.object({
				office: officeParameter,
				pattern: z.string().min(1).default('*').describe('E.g. `G*`.'),
				orderBy: z.string().min(1).optional().describe('A field of the results, e.g. `name`.'),
				ascending: z.boolean().default(true),
				...restPage,
			}),
			annotations: readOnly,
		},
		({ office, pattern, orderBy, ascending, limit, offset }) =>
			run(context, async (context) => {
				let search = fixedAssets(context, office).classes(pattern).limit(limit).offset(offset);

				if (orderBy !== undefined) {
					search = search.orderBy(orderBy, ascending);
				}

				const page = await search.get();

				return jsonResult({ ...page, items: page.items.map(withoutCompany) });
			}),
	);

	server.registerTool(
		'get-fixed-asset-class',
		{
			title: 'Get fixed asset class',
			description: `A class of the new fixed assets module by its GUID, with its accounts and depreciation settings per regime. ${restScopes}`,
			inputSchema: z.object({ office: officeParameter, id: guid('class') }),
			annotations: readOnly,
		},
		({ office, id }) =>
			run(context, async (context) => jsonResult(withoutCompany(await fixedAssets(context, office).getClass(id)))),
	);

	server.registerTool(
		'list-fixed-asset-groups',
		{
			title: 'List fixed asset groups',
			description: `The groups of the new fixed assets module: assets that are depreciated together. ${restScopes}`,
			inputSchema: z.object({ office: officeParameter, ...restPage }),
			annotations: readOnly,
		},
		({ office, limit, offset }) =>
			run(context, async (context) => {
				const page = await fixedAssets(context, office).groups().limit(limit).offset(offset).get();

				return jsonResult({ ...page, items: page.items.map(withoutCompany) });
			}),
	);

	server.registerTool(
		'get-fixed-asset-group',
		{
			title: 'Get fixed asset group',
			description: `A group of the new fixed assets module by its GUID, with its stop value per year and regime. ${restScopes}`,
			inputSchema: z.object({ office: officeParameter, id: guid('group') }),
			annotations: readOnly,
		},
		({ office, id }) =>
			run(context, async (context) => jsonResult(withoutCompany(await fixedAssets(context, office).getGroup(id)))),
	);

	server.registerTool(
		'queue-fixed-asset-reconciliation-report',
		{
			title: 'Queue fixed asset reconciliation report',
			description: `Ask Twinfield to make a reconciliation report of the new fixed assets module: the values of the assets up to a period, in one regime, optionally for a range of statuses and classes or one location. Twinfield makes it in the background; returns the report ID for get-fixed-asset-reconciliation-report. Changes no bookkeeping data. ${restScopes}`,
			inputSchema: z.object({
				office: officeParameter,
				period: period.describe('Up to this period, `yyyy/pp`, e.g. `2026/12`.'),
				regime,
				statusFrom: z.enum(fixedAssetStatuses).optional(),
				statusTo: z.enum(fixedAssetStatuses).optional(),
				classCodeFrom: z.string().min(1).optional().describe('Class code, e.g. `GEBOUWEN`.'),
				classCodeTo: z.string().min(1).optional(),
				location: z.string().min(1).optional(),
			}),
			annotations: readOnly,
		},
		({ office, ...request }) =>
			run(context, async (context) =>
				jsonResult({ reportId: await fixedAssets(context, office).queueReconciliationReport(request) }),
			),
	);

	server.registerTool(
		'get-fixed-asset-reconciliation-report',
		{
			title: 'Get fixed asset reconciliation report',
			description: `A reconciliation report queued with queue-fixed-asset-reconciliation-report. While Twinfield still makes it, returns \`ready: false\`: wait a few seconds and try again. ${restScopes}`,
			inputSchema: z.object({ office: officeParameter, reportId: z.string().min(1) }),
			annotations: readOnly,
		},
		({ office, reportId }) =>
			run(context, async (context) => {
				const resource = fixedAssets(context, office);

				if (!(await resource.isReconciliationReportReady(reportId))) {
					return jsonResult({ reportId, ready: false });
				}

				const file = await resource.downloadReconciliationReport(reportId);
				const text = new TextDecoder().decode(file.contents);
				let report: unknown = text;

				try {
					report = JSON.parse(text);
				} catch {
					// Not JSON: passed on as text.
				}

				return jsonResult({ reportId, ready: true, fileName: file.fileName, report });
			}),
	);
}

/** The free texts without the fields that are left out. */
function freeTexts(
	values: Partial<Record<1 | 2 | 3 | 4 | 5, string | null | undefined>> | undefined,
): Partial<Record<1 | 2 | 3 | 4 | 5, string | null>> | undefined {
	return values === undefined ? undefined : definedOnly(values);
}
