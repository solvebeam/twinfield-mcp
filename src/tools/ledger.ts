import type { McpServer } from '@modelcontextprotocol/server';
import {
	addHierarchyNode,
	type ChildValidation,
	type CodeNameSearch,
	type CostCenterResource,
	changeHierarchyNode,
	type DimensionGroupResource,
	type DimensionTypeResource,
	dimensionGroupValidation,
	dimensionTypeValidation,
	dimensionValidation,
	findHierarchyNode,
	type GeneralLedgerAccountResource,
	type Hierarchy,
	type HierarchyAccessInput,
	type HierarchyAccountInput,
	type HierarchyInput,
	type HierarchyNodeInput,
	type HierarchyResource,
	hierarchyTree,
	matchesCodeMask,
	removeHierarchyNode,
	type Twinfield,
} from '@solvebeam/twinfield';
import { z } from 'zod';
import { companyClient, officeParameter, type ToolContext } from '../context.js';
import { jsonResult, run } from '../result.js';
import { readOnly } from './annotations.js';
import { dateTime, code as sharedCode, withoutCompany } from './shared.js';
import { create, irreversible, irreversibleRules, period, update, writeRules } from './write.js';

/** What the Finder searches of this toolset share. */
const searchFields = {
	pattern: z
		.string()
		.min(1)
		.default('*')
		.describe('`*` matches any characters, `?` one character, e.g. `8*` or `*revenue*`.'),
	searchIn: z.enum(['codeAndName', 'code', 'name']).default('codeAndName').describe('Where the pattern must match.'),
	limit: z.number().int().min(1).max(1000).default(100).describe('The maximum number of results.'),
	offset: z.number().int().min(0).default(0).describe('The number of results to skip, for the next page.'),
};

const modifiedSince = dateTime
	.optional()
	.describe('Only items changed on or after this moment, `yyyy-mm-dd` or `yyyy-mm-ddThh:mm:ss`, Twinfield local time.');

interface SearchValues {
	pattern: string;
	searchIn: 'codeAndName' | 'code' | 'name';
	limit: number;
	offset: number;
}

/** One page of a Finder search, without the company that every item repeats. */
export async function searchPage<T extends object>(
	search: CodeNameSearch<T>,
	{ searchIn, limit, offset }: Omit<SearchValues, 'pattern'>,
): Promise<{ totalRows: number; offset: number; items: Omit<T, 'company' | 'organisation'>[] }> {
	const field = searchIn === 'code' ? search.inCode() : searchIn === 'name' ? search.inName() : search.inCodeAndName();
	const { totalRows, items } = await field.limit(limit).offset(offset).get();

	return { totalRows, offset, items: items.map(withoutCompany) };
}

const accountType = z
	.enum(['BAS', 'PNL'])
	.describe('`BAS` balance sheet account (assets, liabilities) or `PNL` profit and loss account (revenue, costs).');

const childValidation = z.object({
	type: z
		.enum(['type', 'code', 'group'])
		.describe(
			'`type` any dimension of a dimension type (e.g. `KPL`), `code` one dimension, `group` any dimension in a dimension group.',
		),
	value: z.string().min(1).describe('The dimension type, dimension code or dimension group code.'),
	level: z
		.number()
		.int()
		.min(0)
		.max(4)
		.optional()
		.describe(
			'Financial level: 2 customers, suppliers and cost centers, 3 projects and fixed assets, 4 activities, 0 any level (groups only). Optional for the standard dimension types and for groups; required for `code`.',
		),
});

function childValidations(values: z.infer<typeof childValidation>[] | undefined): ChildValidation[] | undefined {
	return values?.map(({ type, value, level }) => {
		if (type === 'type') {
			return dimensionTypeValidation(value, level);
		}

		if (type === 'group') {
			return dimensionGroupValidation(value, level);
		}

		if (level === undefined) {
			throw new TypeError(`Give the level of dimension ${value}, e.g. 2 for a cost center.`);
		}

		return dimensionValidation(value, level);
	});
}

const accountFields = {
	shortName: z.string().max(20).nullable().optional().describe('`null` clears it.'),
	activeFrom: period
		.nullable()
		.optional()
		.describe('First period the account can be used in, `yyyy/pp`; `null` for no limit.'),
	activeUntil: period
		.nullable()
		.optional()
		.describe('Last period the account can be used in, `yyyy/pp`; `null` for no limit.'),
	matchable: z
		.boolean()
		.optional()
		.describe('Whether transaction lines on the account can be matched, e.g. a suspense or interim account.'),
	subAnalysis: z
		.enum(['required', 'notAllowed', 'optional'])
		.optional()
		.describe(
			'Whether transaction lines need a dimension 2, e.g. a cost center or customer. Usual: `optional` for profit and loss accounts.',
		),
	vatCode: z
		.string()
		.nullable()
		.optional()
		.describe('Default VAT code, e.g. `VH`, or `#` for no VAT; `null` clears it.'),
	vatCodeFixed: z
		.boolean()
		.optional()
		.describe('With `true`, lines can only use the default VAT code. Needs a VAT code.'),
	childValidations: z
		.array(childValidation)
		.optional()
		.describe(
			'Which dimensions lines may have below the account, e.g. only cost centers: `[{ "type": "type", "value": "KPL" }]`. Replaces all; `[]` removes them.',
		),
	groups: z.array(z.string().min(1)).optional().describe('Dimension group codes. Replaces all; `[]` removes them.'),
};

/** The accounts of the type, or with no type balance sheet first, then profit and loss. */
async function findAccount(
	company: Twinfield,
	code: string,
	type: 'BAS' | 'PNL' | undefined,
): Promise<{ resource: GeneralLedgerAccountResource; type: 'BAS' | 'PNL' }> {
	const types = type === undefined ? (['BAS', 'PNL'] as const) : [type];

	for (const candidate of types) {
		const resource = candidate === 'BAS' ? company.balanceSheetAccounts : company.profitAndLossAccounts;

		if (types.length === 1 || (await resource.find(code)) !== undefined) {
			return { resource, type: candidate };
		}
	}

	throw new Error(`There is no balance sheet or profit and loss account ${code}.`);
}

const hierarchyAccount = z.object({
	type: accountType,
	code: z.string().min(1).describe('Code of the general ledger account, e.g. `1100`.'),
	balanceType: z
		.enum(['balance', 'debit', 'credit'])
		.default('balance')
		.describe(
			'`balance` the whole balance, or only a `debit` or `credit` balance, e.g. for a bank account that can be negative.',
		),
});

const hierarchyNodeFields = {
	code: z.string().min(1).describe('Node code, unique within the reporting structure, e.g. `A1`.'),
	name: z.string().min(1),
	description: z.string().nullable().optional(),
	accounts: z.array(hierarchyAccount).optional().describe('General ledger accounts of the office to bind to the node.'),
};

const newHierarchyNode = z.object({
	...hierarchyNodeFields,
	parent: z
		.string()
		.min(1)
		.optional()
		.describe(
			'Code of the parent node; leave it out for a node right below the root. A parent must come before its children.',
		),
});

const accessRight = z.object({
	type: z
		.enum(['none', 'use', 'bind', 'edit'])
		.describe('`use` in reports, `bind` accounts to it, `edit` the structure, or `none`.'),
	officeCode: z.string().min(1).optional(),
	roleCode: z.string().min(1).optional(),
	userCode: z.string().min(1).optional(),
});

function accessRights(values: z.infer<typeof accessRight>[]): HierarchyAccessInput[] {
	return values.map(({ type, officeCode, roleCode, userCode }) => ({
		type,
		...(officeCode === undefined ? {} : { officeCode }),
		...(roleCode === undefined ? {} : { roleCode }),
		...(userCode === undefined ? {} : { userCode }),
	}));
}

function accountInputs(values: z.infer<typeof hierarchyAccount>[] | undefined): HierarchyAccountInput[] | undefined {
	return values?.map(({ type, code, balanceType }) => ({ type, code, balanceType }));
}

function addNodes(input: HierarchyInput, nodes: z.infer<typeof newHierarchyNode>[]): HierarchyInput {
	return nodes.reduce((result, { parent, accounts, description, ...node }) => {
		const nodeInput: HierarchyNodeInput = {
			...node,
			...(description === undefined ? {} : { description }),
			...(accounts === undefined ? {} : { accounts: accountInputs(accounts) ?? [] }),
		};

		return addHierarchyNode(result, nodeInput, parent);
	}, input);
}

function hierarchyResult(hierarchy: Hierarchy, tree: boolean): Record<string, unknown> {
	return { ...withoutCompany(hierarchy), ...(tree ? { tree: hierarchyTree(hierarchy).join('\n') } : {}) };
}

const ledgerAccountTypes = [
	'balance',
	'profitAndLoss',
	'debtor',
	'creditor',
	'costCenter',
	'project',
	'activity',
	'fixedAsset',
] as const;

const restScopes = 'Needs the REST API scopes of the login.';

export function registerLedgerTools(server: McpServer, context: ToolContext, write: boolean): void {
	registerGeneralLedgerAccountTools(server, context, write);
	registerCostCenterTools(server, context, write);
	registerDimensionTypeTools(server, context, write);
	registerDimensionGroupTools(server, context, write);
	registerHierarchyTools(server, context, write);
	registerLedgerAccountTools(server, context);
}

function registerGeneralLedgerAccountTools(server: McpServer, context: ToolContext, write: boolean): void {
	const accounts = (
		context: ToolContext,
		office: string | undefined,
		type: 'BAS' | 'PNL',
	): GeneralLedgerAccountResource => {
		const company = companyClient(context, office);

		return type === 'BAS' ? company.balanceSheetAccounts : company.profitAndLossAccounts;
	};

	server.registerTool(
		'search-general-ledger-accounts',
		{
			title: 'Search general ledger accounts',
			description:
				'Search the balance sheet (`BAS`) or profit and loss (`PNL`) accounts of an office by code and name: the first dimension (`dim1`) of transaction lines. Returns code and name; use get-general-ledger-account for the settings.',
			inputSchema: z.object({
				office: officeParameter,
				type: accountType,
				...searchFields,
				group: z.string().min(1).optional().describe('Only accounts in this dimension group; wildcards are allowed.'),
				includeHidden: z.boolean().default(false).describe('Also hidden accounts, with `hidden: true`.'),
				modifiedSince,
			}),
			annotations: readOnly,
		},
		({ office, type, pattern, group, includeHidden, modifiedSince, ...page }) =>
			run(context, async (context) => {
				let search = accounts(context, office, type).search(pattern);

				if (group !== undefined) {
					search = search.group(group);
				}
				if (includeHidden) {
					search = search.includeHidden();
				}
				if (modifiedSince !== undefined) {
					search = search.modifiedSince(modifiedSince);
				}

				return jsonResult(await searchPage(search, page));
			}),
	);

	server.registerTool(
		'get-general-ledger-account',
		{
			title: 'Get general ledger account',
			description:
				'A general ledger account with its settings: name, active periods, whether it is matchable, whether lines need a dimension 2 (`subAnalysis`), default VAT code, child validations (which dimensions are allowed below it) and dimension groups. Without `type`, looks in the balance sheet accounts first, then in the profit and loss accounts.',
			inputSchema: z.object({
				office: officeParameter,
				code: z.string().min(1).describe('Account code, e.g. `8000`.'),
				type: accountType.optional(),
			}),
			annotations: readOnly,
		},
		({ office, code, type }) =>
			run(context, async (context) => {
				const { resource } = await findAccount(companyClient(context, office), code, type);

				return jsonResult(withoutCompany(await resource.get(code)));
			}),
	);

	if (!write) {
		return;
	}

	server.registerTool(
		'create-general-ledger-account',
		{
			title: 'Create general ledger account',
			description: `Add a balance sheet or profit and loss account to the chart of accounts of an office. Fails when the code exists. Only what you set is sent; anything else gets the default of the dimension type. Check the code format with get-dimension-type (\`BAS\` or \`PNL\`).

${writeRules}`,
			inputSchema: z.object({
				office: officeParameter,
				type: accountType,
				code: z.string().min(1).describe('In the format of the dimension type, e.g. `8010`.'),
				name: z.string().min(1).max(80),
				...accountFields,
			}),
			annotations: create,
		},
		({ office, type, childValidations: validations, ...account }) =>
			run(context, async (context) =>
				jsonResult(
					withoutCompany(
						await accounts(context, office, type).create({
							...account,
							childValidations: childValidations(validations),
						}),
					),
				),
			),
	);

	server.registerTool(
		'update-general-ledger-account',
		{
			title: 'Update general ledger account',
			description: `Change a balance sheet or profit and loss account. Give only what changes; everything else keeps its value, \`null\` clears a value. \`childValidations\` and \`groups\` replace the current ones. Read the account first and show the user the old and the new values.

${writeRules}`,
			inputSchema: z.object({
				office: officeParameter,
				type: accountType,
				code: z.string().min(1).describe('Code of the account.'),
				name: z.string().min(1).max(80).optional(),
				...accountFields,
			}),
			annotations: update,
		},
		({ office, type, code, childValidations: validations, ...changes }) =>
			run(context, async (context) =>
				jsonResult(
					withoutCompany(
						await accounts(context, office, type).update(code, {
							...changes,
							childValidations: childValidations(validations),
						}),
					),
				),
			),
	);

	server.registerTool(
		'delete-general-ledger-account',
		{
			title: 'Delete general ledger account',
			description: `Delete a balance sheet or profit and loss account. When it is in use (a transaction, VAT code or article), Twinfield hides it instead: the result says \`deleted\` or \`hidden\`. activate-general-ledger-account brings it back.

${writeRules}

${irreversibleRules}`,
			inputSchema: z.object({ office: officeParameter, type: accountType, code: z.string().min(1) }),
			annotations: irreversible,
		},
		({ office, type, code }) =>
			run(context, async (context) => jsonResult({ code, result: await accounts(context, office, type).delete(code) })),
	);

	server.registerTool(
		'activate-general-ledger-account',
		{
			title: 'Activate general ledger account',
			description: `Make a deleted or hidden balance sheet or profit and loss account active again.

${writeRules}`,
			inputSchema: z.object({ office: officeParameter, type: accountType, code: z.string().min(1) }),
			annotations: update,
		},
		({ office, type, code }) =>
			run(context, async (context) => {
				await accounts(context, office, type).activate(code);

				return jsonResult({ code, status: 'active' });
			}),
	);
}

function registerCostCenterTools(server: McpServer, context: ToolContext, write: boolean): void {
	const costCenters = (context: ToolContext, office: string | undefined): CostCenterResource =>
		companyClient(context, office).costCenters;
	const code = z.string().min(1).describe('Cost center code, e.g. `100`.');

	server.registerTool(
		'search-cost-centers',
		{
			title: 'Search cost centers',
			description:
				'Search the cost centers (dimension type `KPL`) of an office by code and name: the second dimension (`dim2`) of lines on profit and loss accounts.',
			inputSchema: z.object({ office: officeParameter, ...searchFields, modifiedSince }),
			annotations: readOnly,
		},
		({ office, pattern, modifiedSince, ...page }) =>
			run(context, async (context) => {
				let search = costCenters(context, office).search(pattern);

				if (modifiedSince !== undefined) {
					search = search.modifiedSince(modifiedSince);
				}

				return jsonResult(await searchPage(search, page));
			}),
	);

	server.registerTool(
		'get-cost-center',
		{
			title: 'Get cost center',
			description: 'A cost center with its status (active, hidden or deleted) and whether it is in use.',
			inputSchema: z.object({ office: officeParameter, code }),
			annotations: readOnly,
		},
		({ office, code }) =>
			run(context, async (context) => jsonResult(withoutCompany(await costCenters(context, office).get(code)))),
	);

	if (!write) {
		return;
	}

	server.registerTool(
		'create-cost-center',
		{
			title: 'Create cost center',
			description: `Add a cost center. Fails when the code exists. Check the code format with get-dimension-type (\`KPL\`).

${writeRules}`,
			inputSchema: z.object({ office: officeParameter, code, name: z.string().min(1).max(80) }),
			annotations: create,
		},
		({ office, ...costCenter }) =>
			run(context, async (context) =>
				jsonResult(withoutCompany(await costCenters(context, office).create(costCenter))),
			),
	);

	server.registerTool(
		'update-cost-center',
		{
			title: 'Update cost center',
			description: `Rename a cost center; the name is the only setting of a cost center.

${writeRules}`,
			inputSchema: z.object({ office: officeParameter, code, name: z.string().min(1).max(80) }),
			annotations: update,
		},
		({ office, code, name }) =>
			run(context, async (context) =>
				jsonResult(withoutCompany(await costCenters(context, office).update(code, { name }))),
			),
	);

	server.registerTool(
		'delete-cost-center',
		{
			title: 'Delete cost center',
			description: `Delete a cost center. When it is used in a transaction, Twinfield hides it instead: the result says \`deleted\` or \`hidden\`. activate-cost-center brings it back.

${writeRules}

${irreversibleRules}`,
			inputSchema: z.object({ office: officeParameter, code }),
			annotations: irreversible,
		},
		({ office, code }) =>
			run(context, async (context) => jsonResult({ code, result: await costCenters(context, office).delete(code) })),
	);

	server.registerTool(
		'activate-cost-center',
		{
			title: 'Activate cost center',
			description: `Make a deleted or hidden cost center active again.

${writeRules}`,
			inputSchema: z.object({ office: officeParameter, code }),
			annotations: update,
		},
		({ office, code }) =>
			run(context, async (context) => {
				await costCenters(context, office).activate(code);

				return jsonResult({ code, status: 'active' });
			}),
	);
}

function registerDimensionTypeTools(server: McpServer, context: ToolContext, write: boolean): void {
	const types = (context: ToolContext, office: string | undefined): DimensionTypeResource =>
		companyClient(context, office).dimensionTypes;
	const code = z
		.string()
		.min(1)
		.describe(
			'Dimension type: `BAS` balance sheet, `PNL` profit and loss, `DEB` customers, `CRD` suppliers, `KPL` cost centers, `AST` fixed assets, `PRJ` projects, `ACT` activities.',
		);

	server.registerTool(
		'search-dimension-types',
		{
			title: 'Search dimension types',
			description:
				'The dimension types of an office (BAS, PNL, DEB, CRD, KPL, AST, PRJ, ACT), by code and name. With `financialLevel`, only the types of that level (1 general ledger, 2 e.g. customers, suppliers and cost centers, 3 projects and fixed assets, 4 activities); with `ofDimension`, the types that have a dimension with that code.',
			inputSchema: z.object({
				office: officeParameter,
				...searchFields,
				financialLevel: z.number().int().min(1).max(6).optional(),
				ofDimension: z.string().min(1).optional().describe('A dimension code, e.g. `1000`.'),
			}),
			annotations: readOnly,
		},
		({ office, pattern, financialLevel, ofDimension, ...page }) =>
			run(context, async (context) => {
				let search = types(context, office).search(pattern);

				if (financialLevel !== undefined) {
					search = search.financialLevel(financialLevel);
				}
				if (ofDimension !== undefined) {
					search = search.ofDimension(ofDimension);
				}

				return jsonResult(await searchPage(search, page));
			}),
	);

	server.registerTool(
		'get-dimension-type',
		{
			title: 'Get dimension type',
			description:
				'A dimension type with its settings: name, code mask (the format new codes must match, e.g. `1[0-9][0-9][0-9]`; `[…]` one character of a set, `*` anything, `?` one character, `#` one digit), levels and the labels of the address fields. With `checkCode`, also says whether that code matches the mask: check this before creating a dimension with a code.',
			inputSchema: z.object({
				office: officeParameter,
				code,
				checkCode: z.string().min(1).optional().describe('A code to check against the mask, e.g. `8010`.'),
			}),
			annotations: readOnly,
		},
		({ office, code, checkCode }) =>
			run(context, async (context) => {
				const type = await types(context, office).get(code);

				return jsonResult({
					...withoutCompany(type),
					...(checkCode === undefined ? {} : { checkCode, codeMatchesMask: matchesCodeMask(type.mask, checkCode) }),
				});
			}),
	);

	if (!write) {
		return;
	}

	const label = z.string().max(20).nullable().optional();

	server.registerTool(
		'update-dimension-type',
		{
			title: 'Update dimension type',
			description: `Change the name, code mask or address labels of a dimension type. Dimension types cannot be created or deleted. Twinfield refuses a mask that existing codes do not match. Give only what changes.

${writeRules}`,
			inputSchema: z.object({
				office: officeParameter,
				code,
				name: z.string().min(1).max(40).optional(),
				mask: z.string().min(1).max(80).optional().describe('E.g. `1[0-9][0-9][0-9]`, or `*` for any code.'),
				addressLabels: z
					.object({ field1: label, field2: label, field3: label, field4: label, field5: label, field6: label })
					.optional()
					.describe(
						'Labels of the free address fields of the dimensions of this type; `null` or `""` removes a label so Twinfield hides the field. A field you leave out keeps its label.',
					),
			}),
			annotations: update,
		},
		({ office, code, ...changes }) =>
			run(context, async (context) => jsonResult(withoutCompany(await types(context, office).update(code, changes)))),
	);
}

function registerDimensionGroupTools(server: McpServer, context: ToolContext, write: boolean): void {
	const groups = (context: ToolContext, office: string | undefined): DimensionGroupResource =>
		companyClient(context, office).dimensionGroups;
	const code = sharedCode.describe('Dimension group code, e.g. `NL-CUSTOMERS`.');
	const dimension = z.object({
		type: z.string().min(1).describe('Dimension type, e.g. `DEB`, `CRD`, `KPL` or `PNL`.'),
		code: z.string().min(1).describe('Code of the dimension, e.g. `1000`.'),
	});

	server.registerTool(
		'search-dimension-groups',
		{
			title: 'Search dimension groups',
			description:
				'Search the dimension groups of an office: named sets of dimensions (e.g. key customers or a group of cost centers) to filter searches and reports on. With `dimensionType`, only the groups with dimensions of that type.',
			inputSchema: z.object({
				office: officeParameter,
				...searchFields,
				dimensionType: z.string().min(1).optional().describe('E.g. `DEB`.'),
			}),
			annotations: readOnly,
		},
		({ office, pattern, dimensionType, ...page }) =>
			run(context, async (context) => {
				let search = groups(context, office).search(pattern);

				if (dimensionType !== undefined) {
					search = search.dimensionType(dimensionType);
				}

				return jsonResult(await searchPage(search, page));
			}),
	);

	server.registerTool(
		'get-dimension-group',
		{
			title: 'Get dimension group',
			description: 'A dimension group with its dimensions (type, code and name).',
			inputSchema: z.object({ office: officeParameter, code: z.string().min(1).describe('Dimension group code.') }),
			annotations: readOnly,
		},
		({ office, code }) =>
			run(context, async (context) => jsonResult(withoutCompany(await groups(context, office).get(code)))),
	);

	if (!write) {
		return;
	}

	server.registerTool(
		'create-dimension-group',
		{
			title: 'Create dimension group',
			description: `Add a dimension group with its dimensions, of one or more types. Fails when the code exists.

${writeRules}`,
			inputSchema: z.object({
				office: officeParameter,
				code,
				name: z.string().min(1).max(40),
				shortName: z.string().max(20).optional(),
				dimensions: z.array(dimension).optional(),
			}),
			annotations: create,
		},
		({ office, ...group }) =>
			run(context, async (context) => jsonResult(withoutCompany(await groups(context, office).create(group)))),
	);

	server.registerTool(
		'update-dimension-group',
		{
			title: 'Update dimension group',
			description: `Change a dimension group. Give only what changes. The dimensions become \`dimensions\` (or the current ones when left out), without \`remove\`, with \`add\`.

${writeRules}`,
			inputSchema: z.object({
				office: officeParameter,
				code: z.string().min(1).describe('Dimension group code.'),
				name: z.string().min(1).max(40).optional(),
				shortName: z.string().max(20).nullable().optional().describe('`null` or `""` clears it.'),
				dimensions: z.array(dimension).optional().describe('All dimensions: replaces the current ones.'),
				add: z.array(dimension).optional().describe('Dimensions to add.'),
				remove: z.array(dimension).optional().describe('Dimensions to remove.'),
			}),
			annotations: update,
		},
		({ office, code, ...changes }) =>
			run(context, async (context) => jsonResult(withoutCompany(await groups(context, office).update(code, changes)))),
	);

	server.registerTool(
		'delete-dimension-group',
		{
			title: 'Delete dimension group',
			description: `Delete a dimension group. First removes all its dimensions, so no dimension refers to it anymore; the dimensions themselves stay.

${writeRules}

${irreversibleRules}`,
			inputSchema: z.object({ office: officeParameter, code: z.string().min(1).describe('Dimension group code.') }),
			annotations: irreversible,
		},
		({ office, code }) =>
			run(context, async (context) => {
				await groups(context, office).delete(code);

				return jsonResult({ code, status: 'deleted' });
			}),
	);
}

function registerHierarchyTools(server: McpServer, context: ToolContext, write: boolean): void {
	const hierarchies = (context: ToolContext, office: string | undefined): HierarchyResource =>
		companyClient(context, office).hierarchies;
	const code = z.string().min(1).describe('Code of the reporting structure, e.g. `RGS`.');
	const organisationWide =
		'Reporting structures belong to the organisation: every office has the same nodes, only the bound accounts differ per office.';

	server.registerTool(
		'search-hierarchies',
		{
			title: 'Search reporting structures',
			description: `Search the reporting structures (hierarchies, rapportagestructuren) by code and name: trees of nodes with general ledger accounts, for balance sheet and profit and loss reports. ${organisationWide}`,
			inputSchema: z.object({ office: officeParameter, ...searchFields }),
			annotations: readOnly,
		},
		({ office, pattern, ...page }) =>
			run(context, async (context) => jsonResult(await searchPage(hierarchies(context, office).search(pattern), page))),
	);

	server.registerTool(
		'search-hierarchy-nodes',
		{
			title: 'Search reporting structure nodes',
			description:
				'Search the nodes of a reporting structure by code and name, the root node included. Not in tree order and without accounts: use get-hierarchy for those.',
			inputSchema: z.object({ office: officeParameter, hierarchy: code, ...searchFields }),
			annotations: readOnly,
		},
		({ office, hierarchy, pattern, ...page }) =>
			run(context, async (context) =>
				jsonResult(await searchPage(hierarchies(context, office).searchNodes(hierarchy, pattern), page)),
			),
	);

	server.registerTool(
		'get-hierarchy',
		{
			title: 'Get reporting structure',
			description: `A reporting structure with all nodes, the general ledger accounts of the office bound to them, and the access rights. With \`tree\`, also the tree as text. ${organisationWide}`,
			inputSchema: z.object({
				office: officeParameter,
				code,
				tree: z
					.boolean()
					.default(false)
					.describe('Also the tree as indented text, easier to read for large structures.'),
			}),
			annotations: readOnly,
		},
		({ office, code, tree }) =>
			run(context, async (context) => jsonResult(hierarchyResult(await hierarchies(context, office).get(code), tree))),
	);

	if (!write) {
		return;
	}

	server.registerTool(
		'create-hierarchy',
		{
			title: 'Create reporting structure',
			description: `Add a reporting structure with its nodes, bound accounts and access rights. Fails when the code exists: use update-hierarchy to change one. ${organisationWide}

${writeRules}`,
			inputSchema: z.object({
				office: officeParameter.describe('The office whose general ledger accounts are bound to the nodes.'),
				code,
				name: z.string().min(1),
				description: z.string().optional(),
				nodes: z
					.array(newHierarchyNode)
					.default([])
					.describe('The nodes below the root node, parents before their children.'),
				accessRights: z
					.array(accessRight)
					.default([])
					.describe('For a user, role or office; with no code, for everyone else.'),
			}),
			annotations: create,
		},
		({ office, code, name, description, nodes, accessRights: rights }) =>
			run(context, async (context) => {
				const resource = hierarchies(context, office);

				if ((await resource.find(code)) !== undefined) {
					throw new Error(`Reporting structure ${code} already exists: use update-hierarchy.`);
				}

				const input = addNodes(
					{ code, name, ...(description === undefined ? {} : { description }), accessRights: accessRights(rights) },
					nodes,
				);

				return jsonResult(hierarchyResult(await resource.save(input), false));
			}),
	);

	server.registerTool(
		'update-hierarchy',
		{
			title: 'Update reporting structure',
			description: `Change a reporting structure: its name or description, add, change or remove nodes, or replace the access rights. Reads it first, so everything you do not change stays as it is. Removing a node removes its child nodes and unbinds their accounts. To only (un)bind accounts, use bind-hierarchy-accounts. ${organisationWide}

${writeRules}`,
			inputSchema: z.object({
				office: officeParameter,
				code,
				name: z.string().min(1).optional().describe('New name, of the structure and its root node.'),
				description: z.string().nullable().optional().describe('`null` or `""` clears it.'),
				addNodes: z.array(newHierarchyNode).optional().describe('New nodes, parents before their children.'),
				changeNodes: z
					.array(
						z.object({
							code: z.string().min(1).describe('Code of the node to change.'),
							name: z.string().min(1).optional(),
							description: z.string().nullable().optional(),
							accounts: z.array(hierarchyAccount).optional().describe('Replaces all accounts of the node.'),
						}),
					)
					.optional(),
				removeNodes: z
					.array(z.string().min(1))
					.optional()
					.describe('Codes of the nodes to remove, with their children.'),
				accessRights: z.array(accessRight).optional().describe('Replaces all access rights.'),
			}),
			annotations: update,
		},
		({ office, code, name, description, addNodes: added, changeNodes, removeNodes, accessRights: rights }) =>
			run(context, async (context) => {
				const saved = await hierarchies(context, office).update(code, (current) => {
					let input: HierarchyInput = {
						...current,
						...(name === undefined ? {} : { name }),
						...(description === undefined ? {} : { description }),
						...(rights === undefined ? {} : { accessRights: accessRights(rights) }),
					};

					if (name !== undefined) {
						input = changeHierarchyNode(input, current.rootNode?.code ?? code, (node) => ({ ...node, name }));
					}

					for (const removed of removeNodes ?? []) {
						input = removeHierarchyNode(input, removed);
					}

					for (const { code: nodeCode, name: nodeName, description: nodeDescription, accounts } of changeNodes ?? []) {
						input = changeHierarchyNode(input, nodeCode, (node) => ({
							...node,
							...(nodeName === undefined ? {} : { name: nodeName }),
							...(nodeDescription === undefined ? {} : { description: nodeDescription }),
							...(accounts === undefined ? {} : { accounts: accountInputs(accounts) ?? [] }),
						}));
					}

					return addNodes(input, added ?? []);
				});

				return jsonResult(hierarchyResult(saved, false));
			}),
	);

	const bindInput = z.object({
		office: officeParameter.describe('The office of the general ledger accounts.'),
		hierarchy: code,
		node: z.string().min(1).describe('Code of the node.'),
		accounts: z.array(hierarchyAccount).min(1),
	});

	for (const action of ['bind', 'unbind'] as const) {
		server.registerTool(
			`${action}-hierarchy-accounts`,
			{
				title:
					action === 'bind'
						? 'Bind accounts to a reporting structure node'
						: 'Unbind accounts from a reporting structure node',
				description: `${
					action === 'bind'
						? 'Bind general ledger accounts of the office to a node of a reporting structure. An account can be bound to one node per structure (per balance type).'
						: 'Unbind general ledger accounts of the office from a node of a reporting structure.'
				} Only changes the accounts of this office.

${writeRules}`,
				inputSchema: bindInput,
				annotations: update,
			},
			({ office, hierarchy, node, accounts }) =>
				run(context, async (context) => {
					const resource = hierarchies(context, office);
					const found = findHierarchyNode(await resource.get(hierarchy), node);

					if (found === undefined) {
						throw new Error(`Reporting structure ${hierarchy} has no node ${node}.`);
					}

					await resource[action](found.id, accountInputs(accounts) ?? []);

					return jsonResult({ hierarchy, node, nodeId: found.id, [action === 'bind' ? 'bound' : 'unbound']: accounts });
				}),
		);
	}

	server.registerTool(
		'hide-hierarchy',
		{
			title: 'Hide reporting structure',
			description: `Hide a reporting structure, for every office of the organisation.

${writeRules}

${irreversibleRules}`,
			inputSchema: z.object({ office: officeParameter, code }),
			annotations: irreversible,
		},
		({ office, code }) =>
			run(context, async (context) => {
				await hierarchies(context, office).hide(code);

				return jsonResult({ code, status: 'hidden' });
			}),
	);

	server.registerTool(
		'delete-hierarchy',
		{
			title: 'Delete reporting structure',
			description: `Delete a reporting structure with all its nodes and bound accounts, for every office of the organisation. Reports that use it stop working.

${writeRules}

${irreversibleRules}`,
			inputSchema: z.object({ office: officeParameter, code }),
			annotations: irreversible,
		},
		({ office, code }) =>
			run(context, async (context) => {
				await hierarchies(context, office).delete(code);

				return jsonResult({ code, status: 'deleted' });
			}),
	);
}

function registerLedgerAccountTools(server: McpServer, context: ToolContext): void {
	server.registerTool(
		'search-ledger-accounts',
		{
			title: 'Search ledger accounts (REST)',
			description: `Search the ledger accounts of the REST API: general ledger accounts and the other dimensions, with their GUIDs. Use it to turn the GUIDs that other REST results give (e.g. the account of a VAT code, budget line or fixed asset) into codes. The GUID is the \`uid\` of the dimension elsewhere. ${restScopes}`,
			inputSchema: z.object({
				office: officeParameter,
				pattern: z.string().min(1).default('*').describe('On code and name, e.g. `80*`; `*` matches anything.'),
				types: z.array(z.enum(ledgerAccountTypes)).optional().describe('Only accounts of these types.'),
				modifiedSince: z
					.string()
					.optional()
					.describe('Only accounts changed on or after this moment, `yyyy-mm-ddThh:mm:ssZ` or with an offset.'),
				orderBy: z.enum(['code', 'name']).optional(),
				ascending: z.boolean().default(true),
				limit: z.number().int().min(1).max(1000).default(100),
				offset: z.number().int().min(0).default(0),
			}),
			annotations: readOnly,
		},
		({ office, pattern, types, modifiedSince, orderBy, ascending, limit, offset }) =>
			run(context, async (context) => {
				let search = companyClient(context, office).ledgerAccounts.search(pattern).limit(limit).offset(offset);

				if (types !== undefined) {
					search = search.types(...types);
				}
				if (modifiedSince !== undefined) {
					search = search.modifiedSince(modifiedSince);
				}
				if (orderBy === 'code') {
					search = search.orderByCode(ascending);
				}
				if (orderBy === 'name') {
					search = search.orderByName(ascending);
				}

				const page = await search.get();

				return jsonResult({ ...page, items: page.items.map(withoutCompany) });
			}),
	);

	server.registerTool(
		'get-ledger-account',
		{
			title: 'Get ledger account (REST)',
			description: `A ledger account of the REST API by its GUID: code, name, type and whether lines need a dimension 2. ${restScopes}`,
			inputSchema: z.object({
				office: officeParameter,
				id: z.string().min(1).describe('GUID of the account.'),
			}),
			annotations: readOnly,
		},
		({ office, id }) =>
			run(context, async (context) =>
				jsonResult(withoutCompany(await companyClient(context, office).ledgerAccounts.get(id))),
			),
	);
}
