import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import type { PayRunKey, PayRunVersion, Twinfield } from '@solvebeam/twinfield';
import { z } from 'zod';
import { companyClient, officeParameter, type ToolContext } from '../context.js';
import { jsonResult, run } from '../result.js';
import { readOnly } from './annotations.js';
import { withoutCompany } from './shared.js';
import { amount, create, date, irreversible, irreversibleRules, period, update, writeRules } from './write.js';

const runFields = {
	office: officeParameter,
	payType: z.string().min(1).describe('Pay type of the run, e.g. `SEPANLCT`.'),
	id: z.number().int().min(1).describe('Number (ID) of the run.'),
	version: z
		.object({
			touched: z.number().int().min(0),
			modified: z.string().min(1).describe('Exactly as Twinfield gave it, e.g. `2026-11-10T09:16:30.157`.'),
		})
		.optional()
		.describe(
			'The version of the run from the last step or from get-pay-run. Without it, the tool reads the run first and uses its current version.',
		),
};

const steps = `A pay run goes through these phases: Select (invoices selected) → Manipulate (changed with modify-pay-run) → Authorise (authorise-pay-run; no more changes) → Post (post-pay-run; posted to the in-transfer account and matched with the invoices) → Pay (create-pay-run-files; the SEPA file for the bank) → finish-pay-run. Every step returns the new version of the run; pass it to the next step. After create-pay-run with \`async\` or post-pay-run with \`async\`, Twinfield is still working on the run: wait until get-pay-run shows status Done, and leave out \`version\` in the next step so the tool reads the current one.`;

type RunKey = { payType: string; id: number; version?: { touched: number; modified: string } | undefined };

/** The run with the version to use: the given one, or the current one. */
async function runKey(client: Twinfield, { payType, id, version }: RunKey): Promise<PayRunKey> {
	return { payType, id, version: version ?? (await client.payAndCollect.get(payType, id)).version };
}

function versionResult(version: PayRunVersion, extra: Record<string, unknown> = {}): CallToolResult {
	return jsonResult({
		...extra,
		version: { touched: version.touched, modified: version.modified },
		messages: version.messages,
	});
}

export function registerPaymentTools(server: McpServer, context: ToolContext, write: boolean): void {
	server.registerTool(
		'list-pay-runs',
		{
			title: 'List pay runs',
			description: `The pay runs (Pay & Collect) of an office: payment runs that pay suppliers and direct debit runs that collect from customers, with pay type, phase, status, bank, pay date and version, without the invoices. Use get-pay-run for the invoices.

${steps}`,
			inputSchema: z.object({ office: officeParameter }),
			annotations: readOnly,
		},
		({ office }) =>
			run(context, async (context) =>
				jsonResult({ runs: (await companyClient(context, office).payAndCollect.list()).map(withoutCompany) }),
			),
	);

	server.registerTool(
		'get-pay-run',
		{
			title: 'Get pay run',
			description:
				'A pay run with its summaries (one payment or collection per relation and currency, with the bank account of the relation) and their details (the invoices, with the amount to pay or collect). The IDs of summaries and details are what modify-pay-run needs. Status `Started` means Twinfield is still working on the run.',
			inputSchema: z.object({
				office: officeParameter,
				payType: runFields.payType,
				id: runFields.id,
			}),
			annotations: readOnly,
		},
		({ office, payType, id }) =>
			run(context, async (context) =>
				jsonResult(withoutCompany(await companyClient(context, office).payAndCollect.get(payType, id))),
			),
	);

	if (!write) {
		return;
	}

	server.registerTool(
		'create-pay-run',
		{
			title: 'Create pay run',
			description: `Start a pay run: Twinfield selects the open invoices to pay (payment run, purchase invoices) or collect (direct debit run, sales invoices). No money moves yet. Find the pay types with finder-search, type \`PAY\`, e.g. \`SEPANLCT\` (payments) or \`SEPANLDD\` (direct debits). Without filters, Twinfield uses the settings of the pay type.

With \`async\`, Twinfield selects in the background (for large runs): the run is ready when list-pay-runs shows phase Select with status Done.

${steps}

${writeRules}`,
			inputSchema: z.object({
				office: officeParameter,
				payType: z.string().min(1).describe('Code of the pay type, e.g. `SEPANLCT`.'),
				payDate: date.describe('Pay date, `yyyy-mm-dd`.'),
				period: period.describe('Period the payments are posted in, `yyyy/pp`.'),
				method: z
					.enum(['Detailed', 'Summarise', 'SummariseAndDeduct'])
					.optional()
					.describe(
						'`Detailed`: one payment per invoice; `Summarise`: per relation and currency, without credit invoices; `SummariseAndDeduct`: with credit invoices deducted.',
					),
				directRemove: z
					.boolean()
					.optional()
					.describe(
						'Whether excluded invoices are available for a new run right after posting (`true`), or only after the run is finished.',
					),
				bank: z.string().min(1).optional().describe('Code of the bank (day book) the file is for, e.g. `ING`.'),
				dimensions: z
					.object({ from: z.string().min(1), to: z.string().min(1) })
					.optional()
					.describe('Only invoices of these suppliers or customers, e.g. `{ from: "2000", to: "2999" }`.'),
				maxDueDate: date.optional().describe('Only invoices due on or before this date.'),
				invoiceNumber: z.string().min(1).optional().describe('Only the invoice with this number.'),
				currency: z.string().length(3).optional().describe('Only invoices in this currency, e.g. `EUR`.'),
				discountDaysTolerance: z
					.number()
					.int()
					.min(0)
					.optional()
					.describe('Days a supplier still allows a discount after it expired.'),
				collectionSchema: z.enum(['core', 'b2b']).optional().describe('SEPA scheme of a direct debit run.'),
				settings: z
					.record(z.string(), z.string())
					.optional()
					.describe('Custom settings of the pay type, e.g. `{ "PayCostNational": "0" }`.'),
				async: z.boolean().default(false).describe('Select in the background, for large runs.'),
			}),
			annotations: create,
		},
		({ office, async, ...input }) =>
			run(context, async (context) => {
				const payAndCollect = companyClient(context, office).payAndCollect;

				if (async) {
					return jsonResult({ started: true, messages: await payAndCollect.createAsync(input) });
				}

				const created = await payAndCollect.create(input);

				return jsonResult({ run: withoutCompany(created.run), messages: created.messages });
			}),
	);

	server.registerTool(
		'modify-pay-run',
		{
			title: 'Modify pay run',
			description: `Change a pay run before it is authorised: exclude or include summaries (payments per relation) or details (invoices), pay or collect less of an invoice, or change a discount. Take the IDs from get-pay-run. Only in phase Select (status Done) or Manipulate.

${steps}

${writeRules}`,
			inputSchema: z.object({
				...runFields,
				summaries: z
					.array(
						z.object({
							id: z.number().int().min(1),
							included: z.boolean().optional(),
							details: z
								.array(
									z.object({
										id: z.number().int().min(1),
										included: z.boolean().optional(),
										value: amount
											.optional()
											.describe(
												'Pay or collect only this part of the invoice: not zero, not more than the original value.',
											),
										discountAmount: amount.optional().describe('0 or more.'),
									}),
								)
								.optional(),
						}),
					)
					.min(1),
			}),
			annotations: update,
		},
		({ office, payType, id, version, summaries }) =>
			run(context, async (context) => {
				const payAndCollect = companyClient(context, office).payAndCollect;
				const payRun = await payAndCollect.get(payType, id);

				return versionResult(await payAndCollect.modify(payRun, { summaries }, version ?? payRun.version));
			}),
	);

	server.registerTool(
		'authorise-pay-run',
		{
			title: 'Authorise pay run',
			description: `Authorise a pay run: approve the payments or collections. After this, the run can no longer be changed. Show the user the summaries with relations, IBANs and amounts (get-pay-run) first. Only up to phase Manipulate, with status Done.

${steps}

${writeRules}

${irreversibleRules}`,
			inputSchema: z.object(runFields),
			annotations: irreversible,
		},
		({ office, ...key }) =>
			run(context, async (context) => {
				const client = companyClient(context, office);

				return versionResult(await client.payAndCollect.authorise(await runKey(client, key)));
			}),
	);

	server.registerTool(
		'post-pay-run',
		{
			title: 'Post pay run',
			description: `Post an authorised pay run: Twinfield books the payments or collections to the in-transfer account and matches them with the invoices, which are then no longer open. Only after authorise-pay-run, or again after a post with errors. With \`async\` Twinfield posts in the background (for large runs): read the run with get-pay-run for the result, and leave out \`version\` in the next step, because the version this returns may already be outdated.

${steps}

${writeRules}

${irreversibleRules}`,
			inputSchema: z.object({ ...runFields, async: z.boolean().default(false) }),
			annotations: irreversible,
		},
		({ office, async, ...key }) =>
			run(context, async (context) => {
				const client = companyClient(context, office);
				const payRun = await runKey(client, key);

				return versionResult(
					async ? await client.payAndCollect.postAsync(payRun) : await client.payAndCollect.post(payRun),
				);
			}),
	);

	server.registerTool(
		'create-pay-run-files',
		{
			title: 'Create pay run files',
			description: `Create the payment or direct debit file(s) of a posted pay run, e.g. SEPA XML, to upload to the bank; with automatic bank processing, Twinfield sends them to the bank itself, which moves the money. Twinfield makes more than one file when the bank limits the number of transactions per file. The files are in the result as text.

${steps}

${writeRules}

${irreversibleRules}`,
			inputSchema: z.object({
				...runFields,
				exportSettings: z
					.record(z.string(), z.string())
					.optional()
					.describe('Settings of the file format, by name. Usually not needed.'),
			}),
			annotations: irreversible,
		},
		({ office, exportSettings, ...key }) =>
			run(context, async (context) => {
				const client = companyClient(context, office);
				const payRun = await runKey(client, key);
				const { files, version } = await client.payAndCollect.createFiles(payRun, undefined, exportSettings);
				const decoder = new TextDecoder();

				return versionResult(version, { files: files.map((file) => decoder.decode(file)) });
			}),
	);

	server.registerTool(
		'finish-pay-run',
		{
			title: 'Finish pay run',
			description: `Finish a pay run: before it is posted, this deletes the run and its selection; after its files are created, this ends the run. Either way, all run data is removed from Twinfield; posted transactions stay.

${steps}

${writeRules}

${irreversibleRules}`,
			inputSchema: z.object(runFields),
			annotations: irreversible,
		},
		({ office, ...key }) =>
			run(context, async (context) => {
				const client = companyClient(context, office);

				return jsonResult({ finished: true, messages: await client.payAndCollect.finish(await runKey(client, key)) });
			}),
	);
}
