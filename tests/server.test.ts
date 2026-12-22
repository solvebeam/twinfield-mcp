import browse0303 from '@solvebeam/twinfield-fixtures/soap/browse-030_3.xml?raw';
import customerRead from '@solvebeam/twinfield-fixtures/soap/customer-read.xml?raw';
import customerNotFound from '@solvebeam/twinfield-fixtures/soap/customer-read-not-found.xml?raw';
import officesPage1 from '@solvebeam/twinfield-fixtures/soap/finder-offices-with-id-page-1.xml?raw';
import officesPage2 from '@solvebeam/twinfield-fixtures/soap/finder-offices-with-id-page-2.xml?raw';
import { describe, expect, it } from 'vitest';
import { connect, organisation, processXmlRequest, text, xmlResponse } from './helpers.js';

const columns0303 = [
	'fin.trs.head.code',
	'fin.trs.head.number',
	'fin.trs.head.date',
	'fin.trs.head.status',
	'fin.trs.head.relation',
	'fin.trs.head.username',
	'fin.trs.head.modified',
	'fin.trs.line.dim1',
	'fin.trs.line.dim2',
	'fin.trs.line.debitcredit',
	'fin.trs.line.valuesigned',
	'fin.trs.line.vatcode',
	'fin.trs.line.description',
];

describe('tools', () => {
	it('lists the read-only tools', async () => {
		const { client } = await connect();

		const { tools } = await client.listTools();

		expect(tools.map((tool) => tool.name).sort()).toEqual([
			'browse',
			'finder-search',
			'get-browse-definition',
			'get-office',
			'get-session',
			'list-browse-fields',
			'list-offices',
			'list-periods',
			'read',
		]);

		for (const { name, annotations } of tools) {
			expect(annotations, name).toEqual({ readOnlyHint: true, destructiveHint: false, openWorldHint: true });
		}
	});

	it('gives instructions to the client', async () => {
		const { client } = await connect();

		expect(client.getInstructions()).toContain('list-offices');
	});
});

describe('get-session', () => {
	it('returns the user and organisation, without the access token', async () => {
		const { call } = await connect({ defaultOffice: '1000' });

		const result = await call('get-session');

		expect(result.structuredContent).toEqual({
			userCode: 'JDOE',
			organisation,
			clusterUrl: 'https://example.twinfield.com',
			defaultOffice: '1000',
		});
		expect(text(result)).not.toContain('token-123');
	});
});

describe('list-offices', () => {
	it('lists the offices over all Finder pages', async () => {
		const { call } = await connect({ responses: [xmlResponse(officesPage1), xmlResponse(officesPage2)] });

		const result = await call('list-offices');

		expect(result.isError).toBeUndefined();
		expect((result.structuredContent as { offices: unknown[] }).offices).toContainEqual({
			code: '1000',
			name: 'Example Holding B.V.',
			companyId: '0f8fad5b-d9cb-469f-a165-70867728950e',
			country: 'NL',
			vatPeriod: 1,
			startingQuarter: 21,
		});
	});
});

describe('browse', () => {
	it('returns the rows as objects, at most maxRows', async () => {
		const { call, requests } = await connect({ responses: [xmlResponse(browse0303)], defaultOffice: '1000' });

		const result = await call('browse', {
			code: '030_3',
			columns: columns0303,
			criteria: [
				{ field: 'fin.trs.head.yearperiod', operator: 'between', from: '2026/00', to: '2026/55' },
				{ field: 'fin.trs.head.status', operator: 'equal', from: 'normal' },
			],
			maxRows: 2,
		});

		expect(result.isError).toBeUndefined();
		expect(result.structuredContent).toMatchObject({ totalRows: 3, truncated: true });
		expect((result.structuredContent as { rows: unknown[] }).rows).toHaveLength(2);
		expect(processXmlRequest(requests[0])).toContain('<from>2026/00</from><to>2026/55</to>');
	});

	it('needs `to` for between', async () => {
		const { call, requests } = await connect({ defaultOffice: '1000' });

		const result = await call('browse', {
			code: '030_3',
			columns: ['fin.trs.head.code'],
			criteria: [{ field: 'fin.trs.head.yearperiod', operator: 'between', from: '2026/00' }],
		});

		expect(result.isError).toBe(true);
		expect(text(result)).toContain('needs `to`');
		expect(requests).toHaveLength(0);
	});
});

describe('read', () => {
	it('reads a dimension and returns the XML of Twinfield', async () => {
		const { call, requests } = await connect({ responses: [xmlResponse(customerRead)] });

		const result = await call('read', { office: '1000', type: 'dimensions', dimtype: 'DEB', code: '1000' });

		expect(result.isError).toBeUndefined();
		expect(text(result)).toMatch(/^<dimension/);
		expect(processXmlRequest(requests[0])).toContain(
			'<read><type>dimensions</type><office>1000</office><dimtype>DEB</dimtype><code>1000</code></read>',
		);
	});

	it('returns the message and the XML of Twinfield as error', async () => {
		const { call } = await connect({ responses: [xmlResponse(customerNotFound)] });

		const result = await call('read', { office: '1000', type: 'dimensions', dimtype: 'DEB', code: '9999' });

		expect(result.isError).toBe(true);
		expect(result.content).toHaveLength(2);
	});

	it('needs the elements of the read type', async () => {
		const { call, requests } = await connect();

		const result = await call('read', { office: '1000', type: 'transaction', code: 'VRK' });

		expect(result.isError).toBe(true);
		expect(text(result)).toContain('needs `number`');
		expect(requests).toHaveLength(0);
	});
});

describe('office', () => {
	it('asks for an office when there is no default office', async () => {
		const { call } = await connect();

		const result = await call('list-periods', {});

		expect(result.isError).toBe(true);
		expect(text(result)).toContain('list-offices');
	});
});
