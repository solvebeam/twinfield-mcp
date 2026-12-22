import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import type {
	BudgetAccount,
	BudgetLine,
	BudgetTotalsOptions,
	CodeRange,
	RestFile,
	SpreadingTemplate,
} from '@solvebeam/twinfield';
import { z } from 'zod';
import { companyClient, officeParameter, type ToolContext } from '../context.js';
import { jsonResult, run } from '../result.js';
import { readOnly } from './annotations.js';
import { fileType, guid, year as sharedYear, withoutCompany } from './shared.js';
import { create, irreversible, irreversibleRules, period, update, writeRules } from './write.js';

const restScopes =
	'Needs the REST API scopes of the login (readBudgets and readBudgetScenarios to read, writeBudgets and writeBudgetScenarios to change).';

const budgetId = guid.describe('GUID (`id`) of the budget, from list-budgets.');

const year = sharedYear.describe('The financial year, e.g. `2027`.');

/** An exact decimal: an amount, or a quantity for `qty1` and `qty2`. */
const decimal = z.string().regex(/^-?(0|[1-9]\d*)(\.\d+)?$/, 'Use a number with a point, e.g. 1000.00.');

const modifiedSince = z
	.string()
	.regex(
		/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/,
		'Use yyyy-mm-ddThh:mm:ss with Z or an offset, e.g. 2026-01-01T00:00:00Z.',
	)
	.describe('Only what was created or changed since this moment.');

const paging = {
	orderBy: z.string().min(1).optional().describe('Field to sort on, e.g. `code` or `name`.'),
	descending: z.boolean().default(false),
	limit: z.number().int().min(1).max(10000).default(50),
	offset: z.number().int().min(0).default(0),
};

const accountFields = {
	unitOfMeasure: z
		.enum(['monetary', 'qty1', 'qty2'])
		.default('monetary')
		.describe('`monetary` for amounts, `qty1` or `qty2` for the quantities.'),
	generalLedgerAccountId: guid.describe(
		'GUID (`uid`) of the general ledger account. Budget lines use GUIDs, not codes: read the account to get its `uid`.',
	),
	costCenterId: guid.optional().describe('GUID (`uid`) of the cost center, if the line is per cost center.'),
	projectId: guid.optional().describe('GUID (`uid`) of the project; needs a cost center as well.'),
};

const account = z.object(accountFields);

const distribution = z
	.array(
		z.object({
			period: z.number().int().min(0).describe('Period number, e.g. `1`.'),
			weight: z.number().int().min(0),
		}),
	)
	.min(1)
	.describe(
		'The weight of every period: an amount is spread in proportion, e.g. weights 1, 1, 2 give 25%, 25% and 50%. get-default-spreading-distribution gives the periods.',
	);

function budgetAccount({
	unitOfMeasure,
	generalLedgerAccountId,
	costCenterId,
	projectId,
}: z.infer<typeof account>): BudgetAccount {
	return { unitOfMeasure, generalLedgerAccountId, costCenterId, projectId };
}

function line({ period, ...value }: BudgetLine): Omit<BudgetLine, 'period'> & { period: string } {
	return { ...value, period: `${period.year}/${String(period.number).padStart(2, '0')}` };
}

function template(value: SpreadingTemplate): Omit<SpreadingTemplate, 'company'> {
	return withoutCompany(value);
}

/** CSV as text; XLSX as an embedded resource with the bytes in base64. */
function fileResult(file: RestFile, fileType: 'csv' | 'xlsx'): CallToolResult {
	if (fileType === 'csv') {
		return {
			content: [
				{ type: 'text', text: `${file.fileName} (${file.contentType})` },
				{ type: 'text', text: new TextDecoder().decode(file.contents) },
			],
		};
	}

	return {
		content: [
			{ type: 'text', text: `${file.fileName} (${file.contentType}), ${file.contents.length} bytes` },
			{
				type: 'resource',
				resource: {
					uri: `twinfield://budgets/${encodeURIComponent(file.fileName)}`,
					mimeType: file.contentType || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
					blob: Buffer.from(file.contents).toString('base64'),
				},
			},
		],
	};
}

export function registerBudgetTools(server: McpServer, context: ToolContext, write: boolean): void {
	server.registerTool(
		'search-budgets',
		{
			title: 'Search budgets',
			description:
				'Find budgets (begrotingen) by code and name. The code is what get-budget-totals needs. list-budgets gives the same budgets with their GUIDs, which the budget line tools need.',
			inputSchema: z.object({
				office: officeParameter,
				pattern: z.string().default('*').describe('`*` matches anything, `?` one character, e.g. `2026*`.'),
				field: z.enum(['codeAndName', 'code', 'name']).default('codeAndName').describe('Where the pattern matches.'),
				limit: z.number().int().min(1).max(1000).default(100),
				offset: z.number().int().min(0).default(0),
			}),
			annotations: readOnly,
		},
		({ office, pattern, field, limit, offset }) =>
			run(context, async (context) => {
				let search = companyClient(context, office).budgets.search(pattern).limit(limit).offset(offset);

				search = field === 'code' ? search.inCode() : field === 'name' ? search.inName() : search;

				const { totalRows, items } = await search.get();

				return jsonResult({ totalRows, items: items.map(withoutCompany) });
			}),
	);

	server.registerTool(
		'get-budget-totals',
		{
			title: 'Get budget versus actual',
			description: `Budgeted versus actual amounts of a budget in a year, per general ledger account and period; with \`by\` also per cost center (dimension 2) or project (dimension 3). Each line has \`budget\` and \`actual\` with debit, credit and total (debit minus credit, so revenue is negative). Only lines with a budget or actual amount are returned. Use this for budget control: over- and underspending, forecasts, variance analysis.

Narrow it down with periods and code ranges for large companies. A code range has both ends included; give one end only for exactly that code, and both ends for a range (there are no open-ended ranges). Period 0 is the opening balance, 55 the preceding journal entries.`,
			inputSchema: z.object({
				office: officeParameter,
				code: z.string().min(1).describe('Code of the budget, e.g. `001`. See search-budgets.'),
				year: year,
				by: z
					.enum(['profitAndLoss', 'costCenter', 'project'])
					.default('profitAndLoss')
					.describe(
						'`profitAndLoss`: per account and period; `costCenter`: also per dimension 2; `project`: also per dimension 3.',
					),
				periodFrom: z.number().int().min(0).max(55).optional().describe('First period; default 0.'),
				periodTo: z.number().int().min(0).max(55).optional().describe('Last period; default 55.'),
				generalLedgerAccountFrom: z
					.string()
					.min(1)
					.optional()
					.describe(
						'First general ledger account code of the range, e.g. `8000`. Alone (without `…To`) it means only this code.',
					),
				generalLedgerAccountTo: z
					.string()
					.min(1)
					.optional()
					.describe(
						'Last general ledger account code of the range, included, e.g. `8999`. Alone it means only this code.',
					),
				dimension2From: z
					.string()
					.min(1)
					.optional()
					.describe('First cost center (or customer or supplier) code of the range. Alone it means only this code.'),
				dimension2To: z
					.string()
					.min(1)
					.optional()
					.describe('Last dimension 2 code, included. Alone it means only this code.'),
				dimension3From: z
					.string()
					.min(1)
					.optional()
					.describe('First project (or fixed asset) code of the range. Alone it means only this code.'),
				dimension3To: z
					.string()
					.min(1)
					.optional()
					.describe('Last dimension 3 code, included. Alone it means only this code.'),
				transactions: z
					.enum(['all', 'final', 'provisional'])
					.default('all')
					.describe('Which transactions count for the actual amounts.'),
				regime: z
					.enum(['Generic', 'Fiscal', 'Commercial', 'Economic'])
					.optional()
					.describe('Reporting regime, for offices with more than one; default the one of the office.'),
			}),
			annotations: readOnly,
		},
		(input) =>
			run(context, async (context) => {
				const range = (from: string | undefined, to: string | undefined): CodeRange | undefined =>
					from === undefined && to === undefined ? undefined : { from: from ?? to ?? '', to: to ?? from ?? '' };
				const options: BudgetTotalsOptions = {
					by: input.by,
					periods: { from: input.periodFrom ?? 0, to: input.periodTo ?? 55 },
					generalLedgerAccounts: range(input.generalLedgerAccountFrom, input.generalLedgerAccountTo),
					dimension2: range(input.dimension2From, input.dimension2To),
					dimension3: range(input.dimension3From, input.dimension3To),
					transactions: input.transactions,
					regime: input.regime,
				};
				const totals = await companyClient(context, input.office).budgets.totals(input.code, input.year, options);

				return jsonResult({ code: input.code, year: input.year, totals: totals.map(withoutCompany) });
			}),
	);

	server.registerTool(
		'list-budgets',
		{
			title: 'List budgets (REST)',
			description: `The budgets with their GUIDs (\`id\`), which the budget line tools need. With \`withBalances\`, one item per budget and year with the balance of its monetary lines. ${restScopes}`,
			inputSchema: z.object({
				office: officeParameter,
				pattern: z.string().default('*').describe('On code and name, e.g. `2026*`.'),
				withBalances: z
					.boolean()
					.default(false)
					.describe('The budgets per year, with the balance (debit minus credit).'),
				modifiedSince: modifiedSince.optional(),
				...paging,
			}),
			annotations: readOnly,
		},
		({ office, pattern, withBalances, modifiedSince, orderBy, descending, limit, offset }) =>
			run(context, async (context) => {
				const budgets = companyClient(context, office).budgets;

				if (withBalances) {
					let search = budgets.annual(pattern).limit(limit).offset(offset);

					search = modifiedSince === undefined ? search : search.modifiedSince(modifiedSince);
					search = orderBy === undefined ? search : search.orderBy(orderBy, !descending);

					const page = await search.get();

					return jsonResult({
						...page,
						items: page.items.map(({ budget, ...item }) => ({ ...withoutCompany(budget), ...item })),
					});
				}

				let search = budgets.list(pattern).limit(limit).offset(offset);

				search = modifiedSince === undefined ? search : search.modifiedSince(modifiedSince);
				search = orderBy === undefined ? search : search.orderBy(orderBy, !descending);

				const page = await search.get();

				return jsonResult({ ...page, items: page.items.map(withoutCompany) });
			}),
	);

	server.registerTool(
		'get-budget',
		{
			title: 'Get budget (REST)',
			description: `A budget by its GUID: code, name, description and whether it has lines for the system periods. ${restScopes}`,
			inputSchema: z.object({ office: officeParameter, id: budgetId }),
			annotations: readOnly,
		},
		({ office, id }) =>
			run(context, async (context) => jsonResult(withoutCompany(await companyClient(context, office).budgets.get(id)))),
	);

	server.registerTool(
		'list-budget-periods',
		{
			title: 'List budget periods',
			description: `The periods of a year that budget lines can be for. ${restScopes}`,
			inputSchema: z.object({
				office: officeParameter,
				year,
				includeSystemPeriods: z.boolean().default(false).describe('Also 0 (opening balance) and 55 and up.'),
			}),
			annotations: readOnly,
		},
		({ office, year, includeSystemPeriods }) =>
			run(context, async (context) => {
				const periods = await companyClient(context, office).budgets.periods(year, { includeSystemPeriods });

				return jsonResult({
					year,
					periods: periods.map(({ period, isSystem }) => ({ number: period.number, isSystem })),
				});
			}),
	);

	server.registerTool(
		'list-budget-lines',
		{
			title: 'List budget lines',
			description: `The lines of a budget in a year: the budgeted debit and credit per period and general ledger account (and cost center and project), all by GUID. Amounts for \`monetary\`, quantities for \`qty1\` and \`qty2\`. For budget versus actual by account code, use get-budget-totals. ${restScopes}`,
			inputSchema: z.object({
				office: officeParameter,
				budgetId,
				year,
				period: z.number().int().min(0).max(255).optional().describe('Only this period number.'),
				type: z.enum(['all', 'monetary', 'quantity']).optional().describe('Only amounts or only quantities.'),
				generalLedgerAccountId: guid.optional().describe('Only the lines of this general ledger account (GUID).'),
				costCenterId: guid.optional().describe('Only the lines of this cost center (GUID).'),
				projectId: guid.optional().describe('Only the lines of this project (GUID).'),
				modifiedSince: modifiedSince.optional(),
				...paging,
			}),
			annotations: readOnly,
		},
		(input) =>
			run(context, async (context) => {
				let search = companyClient(context, input.office)
					.budgets.lines(input.budgetId, input.year)
					.limit(input.limit)
					.offset(input.offset);

				search = input.period === undefined ? search : search.period(input.period);
				search = input.type === undefined ? search : search.type(input.type);
				search =
					input.generalLedgerAccountId === undefined
						? search
						: search.generalLedgerAccount(input.generalLedgerAccountId);
				search = input.costCenterId === undefined ? search : search.costCenter(input.costCenterId);
				search = input.projectId === undefined ? search : search.project(input.projectId);
				search = input.modifiedSince === undefined ? search : search.modifiedSince(input.modifiedSince);
				search = input.orderBy === undefined ? search : search.orderBy(input.orderBy, !input.descending);

				const page = await search.get();

				return jsonResult({ ...page, items: page.items.map(line) });
			}),
	);

	server.registerTool(
		'list-budget-account-lines',
		{
			title: 'List budget lines of an account',
			description: `The lines of one account of a budget in a year, all periods: one general ledger account with one unit of measure, and optionally one cost center and project. ${restScopes}`,
			inputSchema: z.object({
				office: officeParameter,
				budgetId,
				year,
				...accountFields,
				limit: paging.limit,
				offset: paging.offset,
			}),
			annotations: readOnly,
		},
		({ office, budgetId, year, limit, offset, ...accountValues }) =>
			run(context, async (context) => {
				const page = await companyClient(context, office)
					.budgets.accountLines(budgetId, year, budgetAccount(accountValues))
					.limit(limit)
					.offset(offset)
					.get();

				return jsonResult({ ...page, items: page.items.map(line) });
			}),
	);

	server.registerTool(
		'get-budget-line',
		{
			title: 'Get budget line',
			description: `One line of a budget: the budgeted debit and credit of an account in a period. ${restScopes}`,
			inputSchema: z.object({ office: officeParameter, budgetId, period, ...accountFields }),
			annotations: readOnly,
		},
		({ office, budgetId, period, ...accountValues }) =>
			run(context, async (context) =>
				jsonResult(
					line(
						await companyClient(context, office).budgets.line(budgetId, { period, ...budgetAccount(accountValues) }),
					),
				),
			),
	);

	server.registerTool(
		'export-budget',
		{
			title: 'Export budget lines',
			description: `The lines of a budget in a year as a CSV (as text) or XLSX file (as a base64 resource), in the format import-budget-lines reads. ${restScopes}`,
			inputSchema: z.object({ office: officeParameter, budgetId, year, fileType }),
			annotations: readOnly,
		},
		({ office, budgetId, year, fileType }) =>
			run(context, async (context) =>
				fileResult(await companyClient(context, office).budgets.export(budgetId, year, fileType), fileType),
			),
	);

	server.registerTool(
		'get-budget-import-template',
		{
			title: 'Get budget import template',
			description: `The empty import file for import-budget-lines, with only the column headers: budget code, general ledger, cost center, project, year, period, debit, credit and the quantities. ${restScopes}`,
			inputSchema: z.object({ office: officeParameter, fileType }),
			annotations: readOnly,
		},
		({ office, fileType }) =>
			run(context, async (context) =>
				fileResult(await companyClient(context, office).budgets.importTemplate(fileType), fileType),
			),
	);

	server.registerTool(
		'list-spreading-templates',
		{
			title: 'List spreading templates',
			description: `The spreading templates (spreidingssleutels): how spread-budget-amount divides a yearly amount over the periods, e.g. more in the high season. ${restScopes}`,
			inputSchema: z.object({
				office: officeParameter,
				pattern: z.string().default('*').describe('On code and name.'),
				withDistribution: z.boolean().default(false).describe('Also the weights of the periods.'),
				modifiedSince: modifiedSince.optional(),
				...paging,
			}),
			annotations: readOnly,
		},
		({ office, pattern, withDistribution, modifiedSince, orderBy, descending, limit, offset }) =>
			run(context, async (context) => {
				let search = companyClient(context, office).spreadingTemplates.search(pattern).limit(limit).offset(offset);

				search = withDistribution ? search.withDistribution() : search;
				search = modifiedSince === undefined ? search : search.modifiedSince(modifiedSince);
				search = orderBy === undefined ? search : search.orderBy(orderBy, !descending);

				const page = await search.get();

				return jsonResult({
					...page,
					items: page.items.map((item) => {
						const { distribution, ...rest } = template(item);

						return withDistribution ? { ...rest, distribution } : rest;
					}),
				});
			}),
	);

	server.registerTool(
		'get-spreading-template',
		{
			title: 'Get spreading template',
			description: `A spreading template by its GUID, with the weight of every period. ${restScopes}`,
			inputSchema: z.object({ office: officeParameter, id: guid.describe('GUID of the spreading template.') }),
			annotations: readOnly,
		},
		({ office, id }) =>
			run(context, async (context) =>
				jsonResult(template(await companyClient(context, office).spreadingTemplates.get(id))),
			),
	);

	server.registerTool(
		'get-default-spreading-distribution',
		{
			title: 'Get default spreading distribution',
			description: `The weights a new spreading template starts with: weight 1 for every period of the office. ${restScopes}`,
			inputSchema: z.object({ office: officeParameter }),
			annotations: readOnly,
		},
		({ office }) =>
			run(context, async (context) =>
				jsonResult({ distribution: await companyClient(context, office).spreadingTemplates.defaultDistribution() }),
			),
	);

	if (!write) {
		return;
	}

	server.registerTool(
		'create-budget',
		{
			title: 'Create budget',
			description: `Add an empty budget (budget scenario). Add lines with create-budget-line, spread-budget-amount, copy-budget-lines or import-budget-lines. ${restScopes}

${writeRules}`,
			inputSchema: z.object({
				office: officeParameter,
				code: z.string().min(1).describe('E.g. `2027`.'),
				name: z.string().min(1),
				description: z.string().optional(),
				useSystemPeriods: z.boolean().default(false).describe('Also budget the system periods (0 and 55 and up).'),
			}),
			annotations: create,
		},
		({ office, ...budget }) =>
			run(context, async (context) =>
				jsonResult(withoutCompany(await companyClient(context, office).budgets.create(budget))),
			),
	);

	server.registerTool(
		'update-budget',
		{
			title: 'Update budget',
			description: `Change the name, description or system periods of a budget; the code cannot change. Give only what changes. ${restScopes}

${writeRules}`,
			inputSchema: z.object({
				office: officeParameter,
				id: budgetId,
				name: z.string().min(1).optional(),
				description: z.string().nullable().optional().describe('`null` removes the description.'),
				useSystemPeriods: z.boolean().optional(),
			}),
			annotations: update,
		},
		({ office, id, ...changes }) =>
			run(context, async (context) =>
				jsonResult(withoutCompany(await companyClient(context, office).budgets.update(id, changes))),
			),
	);

	server.registerTool(
		'delete-budget',
		{
			title: 'Delete budget',
			description: `Delete a budget with all its lines, of all years. ${restScopes}

${writeRules}

${irreversibleRules}`,
			inputSchema: z.object({ office: officeParameter, id: budgetId }),
			annotations: irreversible,
		},
		({ office, id }) =>
			run(context, async (context) => {
				await companyClient(context, office).budgets.delete(id);

				return jsonResult({ id, deleted: true });
			}),
	);

	const lineValues = {
		debit: decimal.describe('Budgeted debit: an amount for `monetary` (costs), else a quantity.'),
		credit: decimal.default('0').describe('Budgeted credit: an amount for `monetary` (revenue), else a quantity.'),
	};

	server.registerTool(
		'create-budget-line',
		{
			title: 'Create budget line',
			description: `Add a line to a budget: the budgeted debit and credit of an account in a period. Fails when the line exists; use update-budget-line then. ${restScopes}

${writeRules}`,
			inputSchema: z.object({ office: officeParameter, budgetId, period, ...accountFields, ...lineValues }),
			annotations: create,
		},
		({ office, budgetId, period, debit, credit, ...accountValues }) =>
			run(context, async (context) => {
				const budgets = companyClient(context, office).budgets;
				const key = { period, ...budgetAccount(accountValues) };

				await budgets.createLine(budgetId, key, debit, credit);

				return jsonResult(line(await budgets.line(budgetId, key)));
			}),
	);

	server.registerTool(
		'update-budget-line',
		{
			title: 'Update budget line',
			description: `Replace the debit and credit of an existing budget line. Show the user the old and the new values. ${restScopes}

${writeRules}`,
			inputSchema: z.object({ office: officeParameter, budgetId, period, ...accountFields, ...lineValues }),
			annotations: update,
		},
		({ office, budgetId, period, debit, credit, ...accountValues }) =>
			run(context, async (context) => {
				const budgets = companyClient(context, office).budgets;
				const key = { period, ...budgetAccount(accountValues) };

				await budgets.updateLine(budgetId, key, debit, credit);

				return jsonResult(line(await budgets.line(budgetId, key)));
			}),
	);

	server.registerTool(
		'delete-budget-lines',
		{
			title: 'Delete budget lines',
			description: `Delete budget lines. \`scope\`:
- \`line\`: one line, of the account in \`period\`.
- \`account\`: all periods of the account in \`year\`.
- \`year\`: all lines of the budget in \`year\`.
${restScopes}

${writeRules}

${irreversibleRules}`,
			inputSchema: z.object({
				office: officeParameter,
				budgetId,
				scope: z.enum(['line', 'account', 'year']),
				year: year.optional().describe('For `account` and `year`.'),
				period: period.optional().describe('For `line`, e.g. `2027/03`.'),
				unitOfMeasure: accountFields.unitOfMeasure,
				generalLedgerAccountId: accountFields.generalLedgerAccountId.optional().describe('For `line` and `account`.'),
				costCenterId: accountFields.costCenterId,
				projectId: accountFields.projectId,
			}),
			annotations: irreversible,
		},
		({ office, budgetId, scope, year, period, unitOfMeasure, generalLedgerAccountId, costCenterId, projectId }) =>
			run(context, async (context) => {
				const budgets = companyClient(context, office).budgets;
				const accountOf = (): BudgetAccount => {
					if (generalLedgerAccountId === undefined) {
						throw new TypeError(`Give generalLedgerAccountId to delete by ${scope}.`);
					}

					return budgetAccount({ unitOfMeasure, generalLedgerAccountId, costCenterId, projectId });
				};

				if (scope === 'line') {
					if (period === undefined) {
						throw new TypeError('Give the period of the line.');
					}

					await budgets.deleteLine(budgetId, { period, ...accountOf() });
				} else {
					if (year === undefined) {
						throw new TypeError(`Give the year to delete by ${scope}.`);
					}

					if (scope === 'account') {
						await budgets.deleteAccountLines(budgetId, year, accountOf());
					} else {
						await budgets.deleteLines(budgetId, year);
					}
				}

				return jsonResult({ budgetId, scope, deleted: true });
			}),
	);

	server.registerTool(
		'copy-budget-lines',
		{
			title: 'Copy budget lines',
			description: `Copy all lines of a budget in one year to another year, multiplied, e.g. multiplier \`1.03\` for 3% more. Lines in the target year may be overwritten. ${restScopes}

${writeRules}`,
			inputSchema: z.object({
				office: officeParameter,
				budgetId,
				year: year.describe('The year to copy from.'),
				targetYear: year.describe('The year to copy to.'),
				multiplier: decimal.default('1').describe('E.g. `1.03` for 3% more, `1` for the same amounts.'),
			}),
			annotations: update,
		},
		({ office, budgetId, year, targetYear, multiplier }) =>
			run(context, async (context) => {
				await companyClient(context, office).budgets.copyLines(budgetId, year, targetYear, multiplier);

				return jsonResult({ budgetId, year, targetYear, multiplier, copied: true });
			}),
	);

	server.registerTool(
		'spread-budget-amount',
		{
			title: 'Spread budget amount',
			description: `Spread a yearly amount over the periods of an account in a budget: evenly, or by a spreading template (see list-spreading-templates). Replaces the debit or credit of the lines of that account in the year. ${restScopes}

${writeRules}`,
			inputSchema: z.object({
				office: officeParameter,
				budgetId,
				year,
				...accountFields,
				amount: decimal.describe('The amount (or quantity) for the whole year.'),
				spreadFor: z.enum(['debit', 'credit']).default('debit').describe('`debit` for costs, `credit` for revenue.'),
				spreadingTemplate: z
					.string()
					.min(1)
					.optional()
					.describe('Code of the spreading template; leave out to spread evenly.'),
			}),
			annotations: update,
		},
		({ office, budgetId, year, amount, spreadFor, spreadingTemplate, ...accountValues }) =>
			run(context, async (context) => {
				await companyClient(context, office).budgets.spread(budgetId, year, budgetAccount(accountValues), amount, {
					spreadFor,
					spreadingTemplate,
				});

				return jsonResult({
					budgetId,
					year,
					amount,
					spreadFor,
					spreadingTemplate: spreadingTemplate ?? null,
					spread: true,
				});
			}),
	);

	server.registerTool(
		'import-budget-lines',
		{
			title: 'Import budget lines',
			description: `Import budget lines from a file with the columns of get-budget-import-template: budget code, general ledger, cost center, project, year, period, debit, credit and the quantities (codes, not GUIDs). Give CSV as text in \`contents\`, or XLSX as base64 in \`contentsBase64\` (a CSV in base64 needs \`fileType\` \`csv\`). Existing lines may be overwritten. When Twinfield refuses the file, the result is an error with its reason in \`error\`. ${restScopes}

${writeRules}`,
			inputSchema: z.object({
				office: officeParameter,
				fileType: z
					.enum(['csv', 'xlsx'])
					.optional()
					.describe(
						'Default `csv` with `contents` and `xlsx` with `contentsBase64`; give `csv` for a CSV file in base64.',
					),
				contents: z.string().min(1).optional().describe('The CSV file as text.'),
				contentsBase64: z.base64().min(1).optional().describe('The XLSX (or CSV) file as base64.'),
			}),
			annotations: update,
		},
		({ office, fileType, contents, contentsBase64 }) =>
			run(context, async (context) => {
				if ((contents === undefined) === (contentsBase64 === undefined)) {
					throw new TypeError('Give either contents or contentsBase64.');
				}

				const file = contents ?? new Uint8Array(Buffer.from(contentsBase64 ?? '', 'base64'));
				const type = fileType ?? (contents === undefined ? 'xlsx' : 'csv');
				const result = await companyClient(context, office).budgets.import(file, type);

				return result.success ? jsonResult(result) : { ...jsonResult(result), isError: true };
			}),
	);

	server.registerTool(
		'create-spreading-template',
		{
			title: 'Create spreading template',
			description: `Add a spreading template: how a yearly budget amount is divided over the periods. ${restScopes}

${writeRules}`,
			inputSchema: z.object({
				office: officeParameter,
				code: z.string().min(1),
				name: z.string().min(1),
				distribution,
			}),
			annotations: create,
		},
		({ office, code, name, distribution }) =>
			run(context, async (context) =>
				jsonResult(template(await companyClient(context, office).spreadingTemplates.create(code, name, distribution))),
			),
	);

	server.registerTool(
		'update-spreading-template',
		{
			title: 'Update spreading template',
			description: `Replace the name and the weights of a spreading template; the code cannot change. Send all weights. ${restScopes}

${writeRules}`,
			inputSchema: z.object({
				office: officeParameter,
				id: guid.describe('GUID of the spreading template.'),
				name: z.string().min(1),
				distribution,
			}),
			annotations: update,
		},
		({ office, id, name, distribution }) =>
			run(context, async (context) =>
				jsonResult(template(await companyClient(context, office).spreadingTemplates.update(id, name, distribution))),
			),
	);

	server.registerTool(
		'delete-spreading-template',
		{
			title: 'Delete spreading template',
			description: `Delete a spreading template. ${restScopes}

${writeRules}

${irreversibleRules}`,
			inputSchema: z.object({ office: officeParameter, id: guid.describe('GUID of the spreading template.') }),
			annotations: irreversible,
		},
		({ office, id }) =>
			run(context, async (context) => {
				await companyClient(context, office).spreadingTemplates.delete(id);

				return jsonResult({ id, deleted: true });
			}),
	);
}
