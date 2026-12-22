import periodProcess from '@solvebeam/twinfield-fixtures/soap/period-process.xml?raw';
import periodYears from '@solvebeam/twinfield-fixtures/soap/period-years.xml?raw';
import projectRead from '@solvebeam/twinfield-fixtures/soap/project-read.xml?raw';
import { describe, expect, it } from 'vitest';
import { connect, processXmlRequest, text, xmlResponse } from './helpers.js';

const json = (value: unknown): Response =>
	new Response(JSON.stringify(value), { status: 200, headers: { 'Content-Type': 'application/json' } });

describe('raw tools', () => {
	it('without write: only the query and GET', async () => {
		const { client, call, requests } = await connect({ toolsets: ['raw'], defaultOffice: '1000' });
		const tools = (await client.listTools()).tools;
		const names = tools.map(({ name }) => name);

		expect(names).toContain('command-query');
		expect(names).toContain('rest-request');
		expect(names).not.toContain('process-xml');
		expect(names).not.toContain('command-process');
		expect(tools.find(({ name }) => name === 'rest-request')?.annotations?.readOnlyHint).toBe(true);

		const post = await call('rest-request', { method: 'POST', path: '/organisations/{organisationId}/x', body: {} });

		expect(post.isError).toBe(true);
		expect(requests).toHaveLength(0);
	});

	it('with write: all four, the changing ones irreversible', async () => {
		const { client } = await connect({ toolsets: ['raw'], write: true });
		const tools = (await client.listTools()).tools;

		expect(tools.find(({ name }) => name === 'command-query')?.annotations).toEqual({
			readOnlyHint: true,
			destructiveHint: false,
			openWorldHint: true,
		});

		for (const name of ['process-xml', 'command-process', 'rest-request']) {
			const tool = tools.find((item) => item.name === name);

			expect(tool?.annotations?.readOnlyHint, name).toBe(false);
			expect(tool?.annotations?.destructiveHint, name).toBe(true);
		}
	});

	it('sends a ProcessXml request as is', async () => {
		const { call, requests } = await connect({
			write: true,
			defaultOffice: '1000',
			responses: [xmlResponse(projectRead)],
		});
		const xml = '<read><type>dimensions</type><office>1000</office><dimtype>PRJ</dimtype><code>P0001</code></read>';
		const result = await call('process-xml', { xml });

		expect(result.isError, text(result)).toBeUndefined();
		expect(text(result)).toContain('<code>P0001</code>');
		expect(processXmlRequest(requests[0])).toBe(xml);
	});

	it('queries a Command & Query service', async () => {
		const { call, requests } = await connect({ defaultOffice: '1000', responses: [xmlResponse(periodYears)] });
		const result = await call('command-query', { service: 'PeriodService', type: 'GetYears' });

		expect(result.isError, text(result)).toBeUndefined();
		expect(text(result)).toContain('Years');
		expect(requests[0]).toContain('GetYears');
		expect(requests[0]).toContain('<h:CompanyCode>1000</h:CompanyCode>');
	});

	it('sends a command with fields, and nil', async () => {
		const { call, requests } = await connect({
			write: true,
			defaultOffice: '1000',
			responses: [xmlResponse(periodProcess)],
		});
		const result = await call('command-process', {
			service: 'PeriodService',
			type: 'ChangeName',
			fields: { Name: { $nil: true }, PeriodNumber: 1, Year: 2026 },
		});

		expect(result.isError, text(result)).toBeUndefined();
		expect(requests[0]).toMatch(/Name i:nil="true"\/>.*PeriodNumber>1<.*Year>2026</);
	});

	it('sends a REST request with the GUIDs and exact numbers', async () => {
		const { call, requests } = await connect({
			write: true,
			responses: [json({ items: [{ code: 'B1' }] }), json({ ok: true })],
		});
		const get = await call('rest-request', { path: '/organisations/{organisationId}/budgets', query: { limit: 10 } });

		expect(get.isError, text(get)).toBeUndefined();
		expect(get.structuredContent).toEqual({ status: 200, body: { items: [{ code: 'B1' }] } });

		const put = await call('rest-request', {
			method: 'PUT',
			path: `/organisations/{organisationId}/x`,
			body: { debit: { $number: '1000.10' }, count: 2 },
		});

		expect(put.isError, text(put)).toBeUndefined();
		expect(requests[1]).toBe('{"debit":1000.10,"count":2}');
	});
});
