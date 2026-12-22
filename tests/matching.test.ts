import auditTrail from '@solvebeam/twinfield-fixtures/rest/matching-audit-trail.json?raw';
import officesPage1 from '@solvebeam/twinfield-fixtures/soap/finder-offices-with-id-page-1.xml?raw';
import officesPage2 from '@solvebeam/twinfield-fixtures/soap/finder-offices-with-id-page-2.xml?raw';
import match from '@solvebeam/twinfield-fixtures/soap/matching-match.xml?raw';
import alreadyMatched from '@solvebeam/twinfield-fixtures/soap/matching-match-already-matched.xml?raw';
import undo from '@solvebeam/twinfield-fixtures/soap/matching-undo.xml?raw';
import undoNotFound from '@solvebeam/twinfield-fixtures/soap/matching-undo-not-found.xml?raw';
import { describe, expect, it } from 'vitest';
import { connect, processXmlRequest, text, xmlResponse } from './helpers.js';

const json = (body: string): Response =>
	new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } });

const matchInput = {
	matchCode: '170',
	matchDate: '2026-11-10',
	lines: [
		{ dayBook: 'KAS', number: 202600014, line: 2, matchValue: '-98.00' },
		{ dayBook: 'VRK', number: 202600070, line: 1, writeOff: { type: 'discount', amount: '2' } },
	],
};

describe('matching tools', () => {
	it('has only the audit trail without write', async () => {
		const { client, call, requests } = await connect({ defaultOffice: '1000' });
		const names = (await client.listTools()).tools.map(({ name }) => name);

		expect(names).toContain('list-matching-audit-trail');
		expect(names).not.toContain('match-transaction-lines');
		expect(names).not.toContain('undo-match');
		await expect(call('match-transaction-lines', matchInput)).rejects.toThrow();
		expect(requests).toHaveLength(0);
	});

	it('reads the audit trail as structured content, without the company, and pages on', async () => {
		const { call } = await connect({
			defaultOffice: '1000',
			responses: [xmlResponse(officesPage1), xmlResponse(officesPage2), json(auditTrail), json(auditTrail)],
		});
		const result = await call('list-matching-audit-trail', { since: '2025-07-01T00:00:00Z', limit: 3 });
		const content = result.structuredContent as {
			events: { eventId: string; logTimestamp: string }[];
			hasMore: boolean;
			nextSince: string;
			skipEventIds: string[];
		};

		expect(result.isError).toBeFalsy();
		expect(content.events).toHaveLength(3);
		expect(content.events[0]).toMatchObject({ eventType: 'Matched', matchNumber: 799, matchDate: '2026-07-20' });
		expect(content.events[0]).not.toHaveProperty('company');
		expect(content.hasMore).toBe(true);
		expect(content.nextSince).toBe(content.events[2]?.logTimestamp);
		expect(content.skipEventIds).toEqual(['e3374aef-09af-12fd-3605-793096c74fb0']);

		const next = await call('list-matching-audit-trail', {
			since: content.nextSince,
			skipEventIds: ['bb50dcff-20da-cb05-8c15-3f72e4780c15'],
		});
		const nextContent = next.structuredContent as { events: { eventId: string }[]; hasMore: boolean };

		expect(nextContent.events.map(({ eventId }) => eventId)).toEqual([
			'fa5971a3-67a5-bf70-7ba1-1ffb2384aa57',
			'e3374aef-09af-12fd-3605-793096c74fb0',
		]);
		expect(nextContent.hasMore).toBe(false);
		expect(next.structuredContent).not.toHaveProperty('nextSince');
	});

	it('says so when paging can not get past one moment', async () => {
		const { call } = await connect({
			defaultOffice: '1000',
			responses: [xmlResponse(officesPage1), xmlResponse(officesPage2), json(auditTrail)],
		});
		const result = await call('list-matching-audit-trail', {
			since: '2025-07-01T00:00:00Z',
			limit: 3,
			skipEventIds: [
				'bb50dcff-20da-cb05-8c15-3f72e4780c15',
				'fa5971a3-67a5-bf70-7ba1-1ffb2384aa57',
				'e3374aef-09af-12fd-3605-793096c74fb0',
			],
		});

		expect(result.isError).toBe(true);
		expect(text(result)).toContain('higher `limit`');
	});

	it('matches lines with partial amounts and write-offs', async () => {
		const { call, requests } = await connect({ write: true, defaultOffice: '1000', responses: [xmlResponse(match)] });
		const result = await call('match-transaction-lines', matchInput);

		expect(result.isError).toBeFalsy();
		expect(processXmlRequest(requests[0])).toBe(
			'<match><set><office>1000</office><matchcode>170</matchcode><matchdate>20261110</matchdate><lines>' +
				'<line><transcode>KAS</transcode><transnumber>202600014</transnumber><transline>2</transline>' +
				'<matchvalue>-98.00</matchvalue></line>' +
				'<line><transcode>VRK</transcode><transnumber>202600070</transnumber><transline>1</transline>' +
				'<writeoff type="discount">2.00</writeoff></line></lines></set></match>',
		);
	});

	it('passes on why Twinfield refuses a match', async () => {
		const { call } = await connect({ write: true, defaultOffice: '1000', responses: [xmlResponse(alreadyMatched)] });
		const result = await call('match-transaction-lines', matchInput);

		expect(result.isError).toBe(true);
		expect(text(result)).toContain('ProcessXmlError');
	});

	it('undoes a match', async () => {
		const { call, requests } = await connect({
			write: true,
			defaultOffice: '1000',
			responses: [xmlResponse(undo), xmlResponse(undoNotFound)],
		});

		expect(
			(await call('undo-match', { dimensionType: 'DEB', dimension: '1000', matchNumber: 12 })).isError,
		).toBeFalsy();
		expect(requests[0]).toContain(
			'<UndoMatch><office>1000</office><dimensionType>DEB</dimensionType><dimension>1000</dimension>' +
				'<matchNumber>12</matchNumber></UndoMatch>',
		);

		const notFound = await call('undo-match', { dimensionType: 'DEB', dimension: '1000', matchNumber: 99 });

		expect(notFound.isError).toBe(true);
		expect(text(notFound)).toContain('MatchNotFoundError');
	});

	it('marks the write tools', async () => {
		const { client } = await connect({ write: true, defaultOffice: '1000' });
		const tools = (await client.listTools()).tools.filter(({ name }) =>
			['match-transaction-lines', 'undo-match'].includes(name),
		);

		expect(tools).toHaveLength(2);

		for (const { name, annotations, description } of tools) {
			expect(annotations?.readOnlyHint, name).toBe(false);
			expect(annotations?.destructiveHint, name).toBe(true);
			expect(description, name).toContain('wait until they agree');
			expect(description?.includes('cannot be undone'), name).toBe(name === 'undo-match');
		}
	});
});
