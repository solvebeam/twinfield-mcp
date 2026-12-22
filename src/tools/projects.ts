import type { McpServer } from '@modelcontextprotocol/server';
import type { ActivityResource, ProjectResource, RateResource, TimeEntryInput } from '@solvebeam/twinfield';
import { z } from 'zod';
import { companyClient, officeParameter, type ToolContext } from '../context.js';
import { jsonResult, run } from '../result.js';
import { readOnly } from './annotations.js';
import { searchFields, searchPage } from './search.js';
import { code as sharedCode, withoutCompany } from './shared.js';
import { create, date, irreversible, irreversibleRules, update, writeRules } from './write.js';

const code = sharedCode.describe('The code, e.g. `P0001`.');

const changeMode = z
	.enum(['allow', 'disallow', 'inherit'])
	.describe(
		'`allow`: fixed, but the user may change it in a timesheet; `disallow`: fixed; `inherit`: taken from the other level (project, activity or user).',
	);

const codeSetting = z
	.union([code, z.null(), z.object({ code: code.nullable().optional(), change: changeMode.optional() })])
	.optional();

const billableSetting = z
	.union([
		z.boolean(),
		z.null(),
		z.object({
			billable: z.boolean().nullable().optional(),
			change: changeMode.optional(),
			forRatio: z.boolean().optional().describe('Whether the hours count for the productivity ratio.'),
		}),
	])
	.optional()
	.describe('Whether hours are billable: `true`, `false`, an object with the change mode, or `null` to inherit.');

const quantity = z.object({
	label: z.string().min(1).max(36).describe('E.g. `KM`.'),
	rate: code.nullable().optional().describe('Rate code of the quantity, e.g. `KM`.'),
	billable: z.boolean().optional(),
	billableLocked: z.boolean().optional().describe('`true` when users may not change `billable` in a timesheet.'),
	mandatory: z.boolean().optional(),
});

/** The time & expenses settings, shared by create, update and save. */
const settingFields = {
	shortName: z.string().max(20).nullable().optional().describe('`null` removes it.'),
	vatCode: z
		.string()
		.nullable()
		.optional()
		.describe(
			'VAT code. The VAT code of an activity goes before the one of its project; the one of a project applies to its activities without VAT code. `null` removes it.',
		),
	validFrom: date.nullable().optional().describe('First date hours can be booked; `null` for no limit.'),
	validTill: date.nullable().optional().describe('Last date hours can be booked; `null` for no limit.'),
	invoiceDescription: z.string().max(128).nullable().optional().describe('Longer description for the invoice.'),
	authoriser: codeSetting.describe('User code of who authorises the hours, e.g. `JDOE`; `null` to inherit.'),
	customer: codeSetting.describe('Customer code to invoice the hours to, e.g. `1010`; `null` to inherit.'),
	billable: billableSetting,
	rate: codeSetting.describe('Rate code for the hours, e.g. `T001`; `null` to inherit.'),
	quantities: z
		.array(quantity)
		.optional()
		.describe('All extra quantities, such as kilometres: one you leave out is removed, `[]` removes all.'),
};

const what = {
	project: {
		plural: 'projects',
		type: 'PRJ',
		maxName: 80,
		about:
			'A project (dimension type PRJ) in Twinfield Time & Expenses: hours are booked on an activity of a project. In the ledger, projects are dimensions at level 3.',
	},
	activity: {
		plural: 'activities',
		type: 'ACT',
		maxName: 40,
		about:
			'An activity (dimension type ACT) in Twinfield Time & Expenses: hours are booked on an activity of a project.',
	},
} as const;

const durationDescription =
	'The duration as Twinfield takes it, a whole number from 1. The Twinfield documentation calls it hours, but its own example fits minutes (240 for 4 hours): check with the user and an earlier entry.';

const timeEntry = z.object({
	type: z
		.enum(['direct', 'indirect', 'personal'])
		.describe('`direct`: on a project and activity; `indirect`: e.g. internal meetings; `personal`: e.g. leave.'),
	user: code.describe('Code of the user the time is entered for, e.g. `JDOE`.'),
	date,
	project: code.optional().describe('Project code; required for `direct` time.'),
	activity: code.optional().describe('Activity code; required for `direct` time.'),
	lines: z
		.array(
			z.discriminatedUnion('type', [
				z.object({
					type: z.literal('time'),
					duration: z.number().int().min(1).describe(durationDescription),
					description: z.string().optional(),
					billable: z.boolean().optional().describe('Left out: Twinfield decides, from the project, activity or rate.'),
					rate: code.optional().describe('Rate code; left out: the default rate.'),
				}),
				z.object({
					type: z.literal('quantity'),
					quantity: z
						.string()
						.regex(/^\d+(\.\d+)?$/, 'Use a number of 0 or more with a point, e.g. 1.5.')
						.describe('The number of units, e.g. kilometres.'),
					rate: code.optional().describe('Rate code, e.g. `KM`; left out: the default rate.'),
					billable: z.boolean().optional(),
				}),
			]),
		)
		.min(1),
});

export function registerProjectTools(server: McpServer, context: ToolContext, write: boolean): void {
	for (const kind of ['project', 'activity'] as const) {
		const { plural, type, maxName, about } = what[kind];
		const resource = (context: ToolContext, office: string | undefined): ProjectResource | ActivityResource => {
			const company = companyClient(context, office);

			return kind === 'project' ? company.projects : company.activities;
		};

		server.registerTool(
			`search-${plural}`,
			{
				title: `Search ${plural}`,
				description: `Find ${plural} by code or name: code and name per match. Use get-${kind} for the settings. ${about}`,
				inputSchema: z.object({
					office: officeParameter,
					...searchFields,
					includeHidden: z
						.boolean()
						.default(false)
						.describe(
							`Also hidden (deleted but used) ${plural}. The results do not say which are hidden: get-${kind} gives the status.`,
						),
				}),
				annotations: readOnly,
			},
			({ office, pattern, includeHidden, ...page }) =>
				run(context, async (context) => {
					const search = resource(context, office).search(pattern);

					return jsonResult(await searchPage(includeHidden ? search.includeHidden() : search, page));
				}),
		);

		server.registerTool(
			`get-${kind}`,
			{
				title: `Get ${kind}`,
				description: `A ${kind} with its time & expenses settings: valid dates, customer, authoriser, billable, rate and extra quantities, each with whether users may change it in a timesheet or it is inherited. ${about}`,
				inputSchema: z.object({ office: officeParameter, code: z.string().min(1).describe(`Code of the ${kind}.`) }),
				annotations: readOnly,
			},
			({ office, code }) =>
				run(context, async (context) => jsonResult(withoutCompany(await resource(context, office).get(code)))),
		);

		if (!write) {
			continue;
		}

		const nameField = z.string().min(1).max(maxName);
		const inheritNote =
			kind === 'project'
				? 'Settings you leave out are inherited from the activity or user. Twinfield links every project to a customer: set `customer`, or leave it inherited so the customer of the activity is used.'
				: 'Settings you leave out are inherited from the project or user.';

		server.registerTool(
			`create-${kind}`,
			{
				title: `Create ${kind}`,
				description: `Add a ${kind}. Fails when the code is in use. ${inheritNote}

${writeRules}`,
				inputSchema: z.object({
					office: officeParameter,
					code: code.describe(`Code in the format of the dimension type ${type} of the office.`),
					name: nameField,
					...settingFields,
				}),
				annotations: create,
			},
			({ office, ...input }) =>
				run(context, async (context) => jsonResult(withoutCompany(await resource(context, office).create(input)))),
		);

		server.registerTool(
			`update-${kind}`,
			{
				title: `Update ${kind}`,
				description: `Change a ${kind}. Give only what changes: a value you leave out stays as it is, \`null\` clears or inherits it. A setting you give (e.g. \`customer\`) replaces the current one as a whole, and so do \`quantities\`.

Read the ${kind} first, and show the user the old and the new values.

${writeRules}`,
				inputSchema: z.object({
					office: officeParameter,
					code: z.string().min(1).describe(`Code of the ${kind}.`),
					name: nameField.optional(),
					...settingFields,
				}),
				annotations: update,
			},
			({ office, code, ...changes }) =>
				run(context, async (context) =>
					jsonResult(withoutCompany(await resource(context, office).update(code, changes))),
				),
		);

		server.registerTool(
			`delete-${kind}`,
			{
				title: `Delete ${kind}`,
				description: `Delete a ${kind}. When it is in use, Twinfield hides it instead: the result is \`deleted\` or \`hidden\`. activate-${kind} makes it active again.

${irreversibleRules}

${writeRules}`,
				inputSchema: z.object({ office: officeParameter, code: z.string().min(1).describe(`Code of the ${kind}.`) }),
				annotations: irreversible,
			},
			({ office, code }) =>
				run(context, async (context) => jsonResult({ code, result: await resource(context, office).delete(code) })),
		);

		server.registerTool(
			`activate-${kind}`,
			{
				title: `Activate ${kind}`,
				description: `Make a deleted or hidden ${kind} active again.

${writeRules}`,
				inputSchema: z.object({ office: officeParameter, code: z.string().min(1).describe(`Code of the ${kind}.`) }),
				annotations: update,
			},
			({ office, code }) =>
				run(context, async (context) => {
					await resource(context, office).activate(code);

					return jsonResult({ code, status: 'active' });
				}),
		);
	}

	registerRateTools(server, context, write);

	if (!write) {
		return;
	}

	server.registerTool(
		'create-time-entries',
		{
			title: 'Create time entries',
			description: `Book hours and quantities (e.g. kilometres) in Twinfield Time & Expenses: per entry the time of one user on one date, for \`direct\` time on a project and activity. Gives back per entry whether it was saved, with the values, rates and customer Twinfield added, or the errors, and the warnings of Twinfield. Twinfield saves the valid entries even when others fail.

Twinfield has no way to read or delete time entries through the API: a wrong booking can only be corrected by the user in Twinfield. ${irreversibleRules}

${writeRules}`,
			inputSchema: z.object({
				office: officeParameter,
				entries: z.array(timeEntry).min(1).max(100),
			}),
			annotations: irreversible,
		},
		({ office, entries }) =>
			run(context, async (context) => {
				const result = await companyClient(context, office).timeEntries.saveMany(entries as TimeEntryInput[]);

				return jsonResult({
					allSaved: result.allSaved,
					results: result.results.map((item) =>
						item.saved
							? {
									index: item.index,
									saved: true,
									timeEntry: withoutCompany(item.timeEntry),
									warnings: item.warnings.map(message),
								}
							: {
									index: item.index,
									saved: false,
									errors: item.errors.map(message),
									warnings: item.warnings.map(message),
								},
					),
				});
			}),
	);
}

function message({ type, path, text }: { type: string; path: string; text: string }): string {
	return `${type} at ${path}: ${text}`;
}

const price = z
	.string()
	.regex(/^\d+(\.\d{1,4})?$/, 'Use a price of 0 or more with a point and at most four decimals, e.g. 55.00.');

const priceInput = z.object({
	from: date.describe('First day the price applies.'),
	until: date.nullable().optional().describe('Last day; leave out or `null` for no end date.'),
	internal: price.describe('Internal rate: the cost price per unit.'),
	external: price.describe('External rate: the selling price per unit.'),
});

function registerRateTools(server: McpServer, context: ToolContext, write: boolean): void {
	const rates = (context: ToolContext, office: string | undefined): RateResource =>
		companyClient(context, office).rates;
	const about =
		'A rate of Twinfield Time & Expenses is the cost (internal) and selling (external) price of an hour (`time`) or of a quantity such as a kilometre (`quantity`), per date range. Activities, projects and time entries refer to a rate by its code.';

	server.registerTool(
		'search-rates',
		{
			title: 'Search rates',
			description: `Find rates by code or name: code and name per match. Use get-rate for the prices. ${about}`,
			inputSchema: z.object({
				office: officeParameter,
				...searchFields,
				type: z.enum(['time', 'quantity']).optional().describe('Only rates of this type.'),
			}),
			annotations: readOnly,
		},
		({ office, pattern, type, ...page }) =>
			run(context, async (context) => {
				const search = rates(context, office).search(pattern);

				return jsonResult(await searchPage(type === undefined ? search : search.rateType(type), page));
			}),
	);

	server.registerTool(
		'get-rate',
		{
			title: 'Get rate',
			description: `A rate with its type, unit, currency and all its prices, oldest first, with their line IDs. ${about}`,
			inputSchema: z.object({ office: officeParameter, code: z.string().min(1).describe('Code of the rate.') }),
			annotations: readOnly,
		},
		({ office, code }) =>
			run(context, async (context) => jsonResult(withoutCompany(await rates(context, office).get(code)))),
	);

	if (!write) {
		return;
	}

	const rateFields = {
		name: z.string().min(1).max(40),
		shortName: z.string().max(20).nullable().optional().describe('`null` clears it.'),
		unit: z
			.number()
			.int()
			.min(1)
			.optional()
			.describe('Number of units the prices are for: 1 (default) per hour or kilometre, 8 per 8 hours.'),
		currency: code.optional().describe('Currency code, e.g. `EUR`.'),
	};
	const rateType = z.enum(['time', 'quantity']).describe('`time` for hours, `quantity` for e.g. kilometres.');

	server.registerTool(
		'create-rate',
		{
			title: 'Create rate',
			description: `Add a rate with at least one price. Fails when the code is in use. Prices may not overlap. ${about}

${writeRules}`,
			inputSchema: z.object({
				office: officeParameter,
				code: code.describe('E.g. `CONSULT`.'),
				type: rateType,
				...rateFields,
				prices: z.array(priceInput).min(1),
			}),
			annotations: create,
		},
		({ office, ...input }) =>
			run(context, async (context) => jsonResult(withoutCompany(await rates(context, office).create(input)))),
	);

	server.registerTool(
		'update-rate',
		{
			title: 'Update rate',
			description: `Change a rate. Give only what changes; prices you leave out are kept. The usual way to change prices is \`newPrice\`: new prices from a date on, and the price without end date ends the day before.

Read the rate first, and show the user the old and the new prices.

${writeRules}`,
			inputSchema: z.object({
				office: officeParameter,
				code: z.string().min(1).describe('Code of the rate.'),
				name: rateFields.name.optional(),
				shortName: rateFields.shortName,
				type: rateType.optional(),
				unit: rateFields.unit,
				currency: rateFields.currency,
				prices: z
					.array(priceInput)
					.optional()
					.describe('Prices to add, or to replace the price with the same start date.'),
				newPrice: z
					.object({ from: date, internal: price, external: price })
					.optional()
					.describe('New prices from a date on, without end date.'),
				removePrices: z.array(date).optional().describe('Start dates of the prices to delete.'),
			}),
			annotations: update,
		},
		({ office, code, ...changes }) =>
			run(context, async (context) => jsonResult(withoutCompany(await rates(context, office).update(code, changes)))),
	);

	server.registerTool(
		'delete-rate',
		{
			title: 'Delete rate',
			description: `Delete a rate. When it is in use, Twinfield hides it instead: the result is \`deleted\` or \`hidden\`. activate-rate makes it active again.

${irreversibleRules}

${writeRules}`,
			inputSchema: z.object({ office: officeParameter, code: z.string().min(1).describe('Code of the rate.') }),
			annotations: irreversible,
		},
		({ office, code }) =>
			run(context, async (context) => jsonResult({ code, result: await rates(context, office).delete(code) })),
	);

	server.registerTool(
		'activate-rate',
		{
			title: 'Activate rate',
			description: `Make a deleted or hidden rate active again.

${writeRules}`,
			inputSchema: z.object({ office: officeParameter, code: z.string().min(1).describe('Code of the rate.') }),
			annotations: update,
		},
		({ office, code }) =>
			run(context, async (context) => {
				await rates(context, office).activate(code);

				return jsonResult({ code, status: 'active' });
			}),
	);
}
