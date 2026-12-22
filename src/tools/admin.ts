import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import type { CurrencyResource, PeriodResource, UserResource } from '@solvebeam/twinfield';
import { z } from 'zod';
import { companyClient, officeParameter, type ToolContext } from '../context.js';
import { jsonResult, run } from '../result.js';
import { readOnly } from './annotations.js';
import { searchFields, searchPage } from './search.js';
import { code, dateTime, year } from './shared.js';
import { create, date, irreversible, irreversibleRules, period, update, writeRules } from './write.js';

const usersOffice = officeParameter.describe(
	'Users belong to the organisation, but Twinfield needs an office in the request: any office code works. Optional when the server has a default office.',
);

/** The settings of a user that create, update and save share. */
const userFields = {
	shortName: z.string().max(20).nullable().optional().describe('`null` clears it.'),
	email: z.string().max(128).optional(),
	type: z
		.enum(['accountant', 'accountantCustomer', 'regular'])
		.optional()
		.describe('Use `regular` for an organisation that is not an accountancy.'),
	acceptExtraCost: z
		.boolean()
		.optional()
		.describe(
			'Accept the extra costs of a new user or of a role that costs more; without it Twinfield refuses. Only when the user agreed to the costs.',
		),
	demo: z.boolean().optional().describe('Only for training; only for `accountantCustomer` users.'),
	password: z
		.string()
		.min(1)
		.optional()
		.describe('For logging in without a Wolters Kluwer account. Only when the user gives it.'),
	culture: z.enum(['cs-CZ', 'da-DK', 'nl-NL', 'en-GB', 'fr-FR', 'de-DE', 'hu-HU']).optional(),
	role: code.optional().describe('Role code, e.g. `LVL1`: what the user may do in Twinfield.'),
	exchangeQuota: z.number().int().min(0).optional().describe('Twinfield Analysis quota.'),
	fileManagerQuota: z.number().int().min(0).optional(),
	invite: z
		.boolean()
		.optional()
		.describe(
			'Invite the user to a Wolters Kluwer account (sends an email), when the user is not invited yet. Needs `culture` and `role`.',
		),
	smsLogin: z
		.object({ phoneNumber: z.string().nullable(), enabled: z.boolean().optional() })
		.optional()
		.describe('Log in with a code by text message.'),
	defaultCompany: z
		.string()
		.min(1)
		.nullable()
		.optional()
		.describe('Office opened after logging in; `null` lets the user choose.'),
	companies: z
		.array(z.string().min(1))
		.min(1)
		.optional()
		.describe('Restricts the user to these office codes, replacing the list.'),
	templateCompanyAccess: z.enum(['none', 'useAndManage', 'companyCreationOnly']).optional(),
	singleSignOn: z
		.enum(['disabled', 'enabled', 'required'])
		.optional()
		.describe('Only when single sign-on is enabled for the organisation.'),
	passwordExpires: date.nullable().optional().describe('`null` for no expiry. Not with single sign-on.'),
	disabled: z
		.object({ from: dateTime, until: dateTime.nullable().optional() })
		.nullable()
		.optional()
		.describe('Disables the account from a moment, until a moment or for good. `null` enables it.'),
	timeAuthoriser: code.nullable().optional().describe('User code of who authorises the hours of this user.'),
	weekHours: z.number().int().min(0).max(168).nullable().optional(),
	expenseDefaults: z
		.object({
			generalLedgerAccount: z.string().nullable().optional(),
			costCenter: z.string().nullable().optional(),
			project: z.string().nullable().optional(),
			activity: z.string().nullable().optional(),
		})
		.optional()
		.describe('Default dimensions for the hour journals; `null` clears one.'),
	federation: z.object({ domain: z.string().min(1), email: z.string().max(128) }).optional(),
};

const periodInput = period.describe('The period, `yyyy/pp`, e.g. `2026/03`.');

export function registerAdminTools(server: McpServer, context: ToolContext, write: boolean): void {
	registerUserTools(server, context, write);
	registerCurrencyTools(server, context, write);
	registerPeriodWriteTools(server, context, write);
}

function registerUserTools(server: McpServer, context: ToolContext, write: boolean): void {
	const users = (context: ToolContext, office: string | undefined): UserResource =>
		companyClient(context, office).users;

	server.registerTool(
		'search-users',
		{
			title: 'Search users',
			description: 'Find Twinfield users of the organisation by code or name: code and name per match.',
			inputSchema: z.object({
				office: usersOffice,
				...searchFields,
				withMutualCompanies: z
					.boolean()
					.default(false)
					.describe('Only users who have access to an office the logged-in user has access to as well.'),
				withoutAccessRules: z.boolean().default(false).describe('Also users the access rules would hide.'),
			}),
			annotations: readOnly,
		},
		({ office, pattern, withMutualCompanies, withoutAccessRules, ...page }) =>
			run(context, async (context) => {
				let search = users(context, office).search(pattern);

				if (withMutualCompanies) {
					search = search.withMutualCompanies();
				}

				if (withoutAccessRules) {
					search = search.withoutAccessRules();
				}

				return jsonResult(await searchPage(search, page));
			}),
	);

	server.registerTool(
		'get-user',
		{
			title: 'Get user',
			description:
				'A Twinfield user with all settings: role, the offices the user may open, login and invitation status, and Time & Expenses settings. Without `code`, the logged-in user.',
			inputSchema: z.object({
				office: usersOffice,
				code: z.string().min(1).optional().describe('The user code, e.g. `JDOE`. Omit for the logged-in user.'),
			}),
			annotations: readOnly,
		},
		({ office, code }) =>
			run(context, async (context) => {
				const client = users(context, office);
				const { organisation: _organisation, ...user } =
					code === undefined ? await client.current() : await client.get(code);

				return jsonResult(user);
			}),
	);

	if (!write) {
		return;
	}

	const costNote =
		'A user can cost money: Twinfield charges per user, depending on the subscription and role. Only set `acceptExtraCost` when the user agreed to the costs.';

	server.registerTool(
		'create-user',
		{
			title: 'Create user',
			description: `Add a Twinfield user to the organisation. Fails when the code is in use. Settings you leave out get the Twinfield default. ${costNote}

${writeRules}`,
			inputSchema: z.object({
				office: usersOffice,
				code: code.describe('E.g. `JDOE`.'),
				name: z.string().min(1).max(40),
				...userFields,
			}),
			annotations: create,
		},
		({ office, ...input }) =>
			run(context, async (context) => {
				const { organisation: _organisation, ...user } = await users(context, office).create(input);

				return jsonResult(user);
			}),
	);

	server.registerTool(
		'update-user',
		{
			title: 'Update user',
			description: `Change a Twinfield user. Give only what changes; everything else stays as it is. \`grantAccessTo\` and \`revokeAccessTo\` change the office list of a user restricted to some offices; for a user with access to all offices, set \`companies\` instead. ${costNote}

Read the user first, and show the user the old and the new values.

${writeRules}`,
			inputSchema: z.object({
				office: usersOffice,
				code: z.string().min(1).describe('The user code.'),
				name: z.string().min(1).max(40).optional(),
				...userFields,
				grantAccessTo: z.array(z.string().min(1)).optional().describe('Office codes to give access to.'),
				revokeAccessTo: z.array(z.string().min(1)).optional().describe('Office codes to take access away from.'),
			}),
			annotations: update,
		},
		({ office, code, name, ...changes }) =>
			run(context, async (context) => {
				const { organisation: _organisation, ...user } = await users(context, office).update(code, {
					...changes,
					...(name === undefined ? {} : { name }),
				});

				return jsonResult(user);
			}),
	);

	server.registerTool(
		'delete-user',
		{
			title: 'Delete user',
			description: `Delete a Twinfield user, so the user can no longer log in. When the user is used in transactions, Twinfield hides it instead: the result is \`deleted\` or \`hidden\`. activate-user makes it active again.

${irreversibleRules}

${writeRules}`,
			inputSchema: z.object({
				office: usersOffice,
				code: z.string().min(1).describe('The user code.'),
				reason: z
					.enum(['product', 'serviceNew', 'pricingNew', 'subscriptionChange', 'defaulting', 'noLongerOperative'])
					.optional()
					.describe(
						'Why: `noLongerOperative` when the user no longer works with Twinfield, e.g. left the organisation.',
					),
				comment: z.string().max(1000).optional().describe('Needs `reason`.'),
			}),
			annotations: irreversible,
		},
		({ office, code, reason, comment }) =>
			run(context, async (context) =>
				jsonResult({ code, result: await users(context, office).delete(code, { reason, comment }) }),
			),
	);

	server.registerTool(
		'activate-user',
		{
			title: 'Activate user',
			description: `Make a deleted or hidden Twinfield user active again, so the user can log in. ${costNote}

${writeRules}`,
			inputSchema: z.object({ office: usersOffice, code: z.string().min(1).describe('The user code.') }),
			annotations: update,
		},
		({ office, code }) =>
			run(context, async (context) => {
				await users(context, office).activate(code);

				return jsonResult({ code, status: 'active' });
			}),
	);
}

const exchangeRate = z
	.string()
	.regex(/^\d+(\.\d+)?$/, 'Use a positive rate with a point, e.g. 1.0850.')
	.describe('Units of this currency per unit of the base currency of the office, e.g. `1.0850`.');

function registerCurrencyTools(server: McpServer, context: ToolContext, write: boolean): void {
	const currencies = (context: ToolContext, office: string | undefined): CurrencyResource =>
		companyClient(context, office).currencies;

	server.registerTool(
		'search-currencies',
		{
			title: 'Search currencies',
			description:
				'Find the currencies of an office by code or name: code and name per match. Use get-currency for the exchange rates.',
			inputSchema: z.object({ office: officeParameter, ...searchFields }),
			annotations: readOnly,
		},
		({ office, pattern, ...page }) =>
			run(context, async (context) => jsonResult(await searchPage(currencies(context, office).search(pattern), page))),
	);

	server.registerTool(
		'get-currency',
		{
			title: 'Get currency',
			description:
				'A currency of an office with its exchange rates, oldest first: each rate applies from its start date until the start date of the next. Fails when the office has no currency with this code.',
			inputSchema: z.object({ office: officeParameter, code: z.string().min(1).describe('E.g. `USD`.') }),
			annotations: readOnly,
		},
		({ office, code }) =>
			run(context, async (context) => {
				const { company: _company, ...currency } = await currencies(context, office).get(code);

				return jsonResult(currency);
			}),
	);

	if (!write) {
		return;
	}

	const rate = z.object({ startDate: date.describe('First day the rate applies.'), rate: exchangeRate });

	server.registerTool(
		'create-currency',
		{
			title: 'Create currency',
			description: `Add a currency to an office, with its exchange rates. Fails when the code is in use.

${writeRules}`,
			inputSchema: z.object({
				office: officeParameter,
				code: code.describe('E.g. `USD`.'),
				name: z.string().min(1),
				shortName: z.string().nullable().optional().describe('E.g. `$`.'),
				rates: z.array(rate).optional(),
			}),
			annotations: create,
		},
		({ office, ...input }) =>
			run(context, async (context) => {
				const { company: _company, ...currency } = await currencies(context, office).create(input);

				return jsonResult(currency);
			}),
	);

	server.registerTool(
		'update-currency',
		{
			title: 'Update currency',
			description: `Change a currency or its exchange rates. Give only what changes: rates you leave out are kept, a rate with the start date of an existing one replaces it.

Read the currency first, and show the user the old and the new values.

${writeRules}`,
			inputSchema: z.object({
				office: officeParameter,
				code: z.string().min(1).describe('E.g. `USD`.'),
				name: z.string().min(1).optional(),
				shortName: z.string().nullable().optional().describe('`null` clears it.'),
				rates: z.array(rate).optional().describe('Rates to add or replace.'),
				removeRates: z.array(date).optional().describe('Start dates of the rates to delete.'),
			}),
			annotations: update,
		},
		({ office, code, ...changes }) =>
			run(context, async (context) => {
				const { company: _company, ...currency } = await currencies(context, office).update(code, changes);

				return jsonResult(currency);
			}),
	);

	server.registerTool(
		'delete-currency',
		{
			title: 'Delete currency',
			description: `Delete a currency of an office, with its exchange rates.

${irreversibleRules}

${writeRules}`,
			inputSchema: z.object({ office: officeParameter, code: z.string().min(1).describe('E.g. `USD`.') }),
			annotations: irreversible,
		},
		({ office, code }) =>
			run(context, async (context) => {
				await currencies(context, office).delete(code);

				return jsonResult({ code, status: 'deleted' });
			}),
	);
}

function registerPeriodWriteTools(server: McpServer, context: ToolContext, write: boolean): void {
	const periods = (context: ToolContext, office: string | undefined): PeriodResource =>
		companyClient(context, office).periods;

	server.registerTool(
		'get-period',
		{
			title: 'Get period',
			description:
				'One period of an office: its name, end date and whether it is open for transactions. Use list-periods for all periods of a year.',
			inputSchema: z.object({ office: officeParameter, period: periodInput }),
			annotations: readOnly,
		},
		({ office, period }) =>
			run(context, async (context) => {
				const { company: _company, ...details } = await periods(context, office).get(period);

				return jsonResult(details);
			}),
	);

	if (!write) {
		return;
	}

	const done = (value: Record<string, unknown>): CallToolResult => jsonResult({ ...value, done: true });

	server.registerTool(
		'create-year',
		{
			title: 'Create financial year',
			description: `Add the next financial year to an office, with this number of periods. Check the years with list-periods first.

${writeRules}`,
			inputSchema: z.object({
				office: officeParameter,
				numberOfPeriods: z.number().int().min(1).max(99).describe('E.g. 12 for months, 4 for quarters.'),
			}),
			annotations: create,
		},
		({ office, numberOfPeriods }) =>
			run(context, async (context) => {
				await periods(context, office).createYear(numberOfPeriods);

				return done({ numberOfPeriods });
			}),
	);

	server.registerTool(
		'change-period-end-date',
		{
			title: 'Change period end date',
			description: `Change the end date of a period.

${writeRules}`,
			inputSchema: z.object({ office: officeParameter, period: periodInput, endDate: date }),
			annotations: update,
		},
		({ office, period, endDate }) =>
			run(context, async (context) => {
				await periods(context, office).changeEndDate(period, endDate);

				return done({ period, endDate });
			}),
	);

	server.registerTool(
		'rename-period',
		{
			title: 'Rename period',
			description: `Change the name of a period, e.g. \`January\`.

${writeRules}`,
			inputSchema: z.object({ office: officeParameter, period: periodInput, name: z.string().min(1) }),
			annotations: update,
		},
		({ office, period, name }) =>
			run(context, async (context) => {
				await periods(context, office).changeName(period, name);

				return done({ period, name });
			}),
	);

	server.registerTool(
		'open-period',
		{
			title: 'Open period',
			description: `Open a period, so transactions can be posted in it again. Reopening a closed period lets the books of a reported period change: ask the user whether that is intended.

${writeRules}`,
			inputSchema: z.object({ office: officeParameter, period: periodInput }),
			annotations: update,
		},
		({ office, period }) =>
			run(context, async (context) => {
				await periods(context, office).open(period);

				return done({ period, open: true });
			}),
	);

	server.registerTool(
		'close-period',
		{
			title: 'Close period',
			description: `Close a period, so no transactions can be posted in it any more. Usually after the VAT return or the period close. open-period opens it again.

${writeRules}`,
			inputSchema: z.object({ office: officeParameter, period: periodInput }),
			annotations: update,
		},
		({ office, period }) =>
			run(context, async (context) => {
				await periods(context, office).close(period);

				return done({ period, open: false });
			}),
	);

	server.registerTool(
		'reset-years',
		{
			title: 'Reset financial years',
			description: `Delete ALL financial years of an office and create \`newYear\` as the first year with \`newNumberOfPeriods\` periods. Only for a new office without transactions.

${irreversibleRules}

${writeRules}`,
			inputSchema: z.object({
				office: officeParameter,
				newYear: year.describe('The first year, e.g. 2026.'),
				newNumberOfPeriods: z.number().int().min(1).max(99).describe('E.g. 12.'),
			}),
			annotations: irreversible,
		},
		({ office, newYear, newNumberOfPeriods }) =>
			run(context, async (context) => {
				await periods(context, office).resetYears(newYear, newNumberOfPeriods);

				return done({ newYear, newNumberOfPeriods });
			}),
	);

	server.registerTool(
		'delete-year',
		{
			title: 'Delete financial year',
			description: `Delete a financial year of an office. Twinfield refuses when the year cannot be deleted, e.g. when it has transactions.

${irreversibleRules}

${writeRules}`,
			inputSchema: z.object({ office: officeParameter, year: year.describe('E.g. 2027.') }),
			annotations: irreversible,
		},
		({ office, year }) =>
			run(context, async (context) => {
				await periods(context, office).deleteYear(year);

				return done({ year, deleted: true });
			}),
	);
}
