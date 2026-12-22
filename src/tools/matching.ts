import type { McpServer } from '@modelcontextprotocol/server';
import type { MatchingAuditTrailEvent } from '@solvebeam/twinfield';
import { z } from 'zod';
import { companyClient, officeParameter, type ToolContext } from '../context.js';
import { jsonResult, run } from '../result.js';
import { readOnly } from './annotations.js';
import { moment, withoutCompany } from './shared.js';
import { date, irreversible, irreversibleRules, signedAmount, update, writeRules } from './write.js';

/** At most this many events with `allPages`, so a long trail does not flood the context. */
const MAX_EVENTS = 2000;

export function registerMatchingTools(server: McpServer, context: ToolContext, write: boolean): void {
	server.registerTool(
		'list-matching-audit-trail',
		{
			title: 'List matching audit trail',
			description: `Matches (afletteringen) that were made or undone on or after a moment, oldest first: which transaction lines were matched with each other (e.g. an invoice and its payment), for how much, by whom, and the match number. The match number and dimension are what undo-match needs. Needs the REST API scopes of the login (\`readBookkeepingMatches\`).

One page has at most \`limit\` events. When \`hasMore\` is true, call again with \`since\` set to \`nextSince\` and \`skipEventIds\` set to the \`skipEventIds\` of the result: \`since\` is inclusive, so Twinfield gives the events of that moment again, and the tool leaves those out. With \`allPages\`, the tool pages through the trail itself.`,
			inputSchema: z.object({
				office: officeParameter,
				since: moment.describe('Start (inclusive), e.g. `2026-11-01T00:00:00Z`.'),
				limit: z.number().int().min(1).max(200).default(200).describe('Events per page, 1 to 200.'),
				skipEventIds: z
					.array(z.string())
					.default([])
					.describe('Events to leave out: the `skipEventIds` of the previous page.'),
				allPages: z.boolean().default(false).describe(`Read all pages since \`since\`, at most ${MAX_EVENTS} events.`),
			}),
			annotations: readOnly,
		},
		({ office, since, limit, skipEventIds, allPages }) =>
			run(context, async (context) => {
				const matching = companyClient(context, office).matching;

				if (allPages) {
					const events: MatchingAuditTrailEvent[] = [];
					let truncated = false;

					for await (const event of matching.auditTrailSince(since)) {
						if (events.length === MAX_EVENTS) {
							truncated = true;
							break;
						}

						events.push(event);
					}

					return jsonResult({
						events: events.map(withoutCompany),
						truncated,
						...(truncated ? { nextSince: events.at(-1)?.logTimestamp } : {}),
					});
				}

				const page = await matching.auditTrail(since, limit);
				const skip = new Set(skipEventIds);
				const events = page.filter((event) => !skip.has(event.eventId));
				const nextSince = page.at(-1)?.logTimestamp;
				const hasMore = page.length === limit && nextSince !== undefined;

				if (hasMore && events.length === 0) {
					throw new Error(
						`More than ${limit} events were logged at ${nextSince}, so paging can't get past them. Call again with a higher \`limit\` or with \`allPages\`.`,
					);
				}

				return jsonResult({
					events: events.map(withoutCompany),
					hasMore,
					...(hasMore
						? {
								nextSince,
								skipEventIds: page.filter((event) => event.logTimestamp === nextSince).map((event) => event.eventId),
							}
						: {}),
				});
			}),
	);

	if (!write) {
		return;
	}

	server.registerTool(
		'match-transaction-lines',
		{
			title: 'Match transaction lines',
			description: `Match (afletteren) existing transaction lines with each other, e.g. a sales invoice with its payment, so they are no longer open items. Each line is a day book code, transaction number and line number. Find the open transactions with browse, e.g. customer transactions (100) or supplier transactions (200) with the columns \`fin.trs.head.code\`, \`fin.trs.head.number\`, \`fin.trs.line.invnumber\` and \`fin.trs.line.openvaluesigned\`. Then read the transaction with get-transaction for the line numbers: for a sales or purchase invoice, the total line (on the customer or supplier) is line 1; for a bank or cash transaction, take the detail line of the payment.

- \`matchCode\`: \`170\` for lines of customers, \`270\` for suppliers, \`370\` for projects, \`070\` for suspense accounts.
- A line without \`matchValue\` and \`writeOff\` is matched for its whole open amount. Give \`matchValue\` for a partial payment (negative on a credit line).
- \`writeOff\` books the difference that is left: \`writeoff\` (write it off), \`discount\` (payment discount) or \`currency\` (exchange rate difference). Use a negative amount on a credit line. Twinfield then makes a transaction for it.

A match can be undone with undo-match.

${writeRules}`,
			inputSchema: z.object({
				office: officeParameter,
				matchCode: z
					.enum(['070', '170', '270', '370'])
					.describe('`170` customers, `270` suppliers, `370` projects, `070` suspense accounts.'),
				matchDate: date.describe('`yyyy-mm-dd`.'),
				lines: z
					.array(
						z.object({
							dayBook: z.string().min(1).describe('Day book (transaction type) code, e.g. `VRK`.'),
							number: z.number().int().min(1).describe('Transaction number, e.g. `202600070`.'),
							line: z.number().int().min(1).describe('Line number, e.g. 1 for the total line of an invoice.'),
							matchValue: signedAmount
								.optional()
								.describe('Only for a partial match, e.g. `119.00`; negative on a credit line; not zero.'),
							writeOff: z
								.object({
									type: z.enum(['writeoff', 'discount', 'currency']),
									amount: signedAmount.describe('Not zero; negative on a credit line.'),
								})
								.optional()
								.describe('Write off the difference, give it as discount or book it as exchange rate difference.'),
						}),
					)
					.min(2)
					.describe('At least two lines, each once.'),
			}),
			annotations: update,
		},
		({ office, ...input }) =>
			run(context, async (context) => {
				await companyClient(context, office).matching.match(input);

				return jsonResult({ matched: true, matchCode: input.matchCode, lines: input.lines.length });
			}),
	);

	server.registerTool(
		'undo-match',
		{
			title: 'Undo match',
			description: `Undo a match set (afletteren ongedaan maken), so its lines are open items again. A transaction Twinfield made for a write-off or discount of the match is deleted. The match number is in the matching audit trail (list-matching-audit-trail) and in browse data (\`fin.trs.line.matchnumber\`).

${writeRules}

${irreversibleRules}`,
			inputSchema: z.object({
				office: officeParameter,
				dimensionType: z
					.string()
					.min(1)
					.describe(
						'Dimension type of the matched lines: `DEB` customer (match code 170), `CRD` supplier (270), `PRJ` project (370), `BAS` general ledger account (070).',
					),
				dimension: z.string().min(1).describe('Code of the customer, supplier, project or account, e.g. `1000`.'),
				matchNumber: z.number().int().min(1),
			}),
			annotations: irreversible,
		},
		({ office, dimensionType, dimension, matchNumber }) =>
			run(context, async (context) => {
				await companyClient(context, office).matching.undo(dimensionType, dimension, matchNumber);

				return jsonResult({ undone: true, dimensionType, dimension, matchNumber });
			}),
	);
}
