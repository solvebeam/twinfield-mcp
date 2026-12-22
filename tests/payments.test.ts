import authorize from '@solvebeam/twinfield-fixtures/soap/pay-and-collect-authorize.xml?raw';
import authorizeError from '@solvebeam/twinfield-fixtures/soap/pay-and-collect-authorize-error.xml?raw';
import createFiles from '@solvebeam/twinfield-fixtures/soap/pay-and-collect-create-files.xml?raw';
import createRun from '@solvebeam/twinfield-fixtures/soap/pay-and-collect-create-run.xml?raw';
import createRunAsync from '@solvebeam/twinfield-fixtures/soap/pay-and-collect-create-run-async.xml?raw';
import finish from '@solvebeam/twinfield-fixtures/soap/pay-and-collect-finish.xml?raw';
import getRunInfo from '@solvebeam/twinfield-fixtures/soap/pay-and-collect-get-run-info.xml?raw';
import getRuns from '@solvebeam/twinfield-fixtures/soap/pay-and-collect-get-runs.xml?raw';
import modify from '@solvebeam/twinfield-fixtures/soap/pay-and-collect-modify.xml?raw';
import post from '@solvebeam/twinfield-fixtures/soap/pay-and-collect-post.xml?raw';
import postAsync from '@solvebeam/twinfield-fixtures/soap/pay-and-collect-post-async.xml?raw';
import { describe, expect, it } from 'vitest';
import { connect, text, xmlResponse } from './helpers.js';

const writeTools = [
	'create-pay-run',
	'modify-pay-run',
	'authorise-pay-run',
	'post-pay-run',
	'create-pay-run-files',
	'finish-pay-run',
];

const irreversibleTools = ['authorise-pay-run', 'create-pay-run-files', 'finish-pay-run', 'post-pay-run'];

const version = { touched: 2, modified: '2026-11-10T09:16:30.157' };

/** The SOAP body of a request, without the envelope. */
const body = (request: string | undefined): string => /<soap:Body>(.*)<\/soap:Body>/s.exec(request ?? '')?.[1] ?? '';

const write = (...responses: string[]) =>
	connect({ write: true, defaultOffice: '1000', responses: responses.map((xml) => xmlResponse(xml)) });

describe('payment tools', () => {
	it('has only the read tools without write', async () => {
		const { client } = await connect({ defaultOffice: '1000' });
		const names = (await client.listTools()).tools.map(({ name }) => name);

		expect(names).toEqual(expect.arrayContaining(['list-pay-runs', 'get-pay-run']));

		for (const name of writeTools) {
			expect(names).not.toContain(name);
		}
	});

	it('marks the write tools, and the irreversible ones', async () => {
		const { client } = await write();
		const tools = (await client.listTools()).tools.filter(({ name }) => writeTools.includes(name));

		expect(tools).toHaveLength(writeTools.length);

		for (const { name, annotations, description } of tools) {
			expect(annotations?.readOnlyHint, name).toBe(false);
			expect(description, name).toContain('wait until they agree');
			expect(annotations?.destructiveHint, name).toBe(name !== 'create-pay-run');
			expect(description?.includes('cannot be undone'), name).toBe(irreversibleTools.includes(name));
		}
	});

	it('lists and reads runs as structured content', async () => {
		const { call, requests } = await connect({
			defaultOffice: '1000',
			responses: [xmlResponse(getRuns), xmlResponse(getRunInfo)],
		});

		const list = await call('list-pay-runs');

		expect(list.isError).toBeFalsy();
		expect(body(requests[0])).toContain('<GetRuns><office>1000</office></GetRuns>');
		expect((list.structuredContent as { runs: Record<string, unknown>[] }).runs[0]).not.toHaveProperty('company');

		const run = await call('get-pay-run', { payType: 'SEPANLCT', id: 12 });

		expect(body(requests[1])).toBe(
			'<GetRunInfo><office>1000</office><payType>SEPANLCT</payType><runId>12</runId></GetRunInfo>',
		);
		expect(run.structuredContent).toMatchObject({
			payType: 'SEPANLCT',
			id: 12,
			phase: 'Select',
			version: { touched: 2 },
			summaries: [{ relation: '2001' }, { relation: '2005' }],
		});
	});

	it('creates a run, also in the background', async () => {
		const { call, requests } = await write(createRun, createRunAsync);
		const input = { payType: 'SEPANLCT', payDate: '2026-11-12', period: '2026/11', method: 'Summarise' };

		const created = await call('create-pay-run', input);

		expect(created.isError).toBeFalsy();
		expect(body(requests[0])).toContain('<CreateRun2><createRunRequest><Office>1000</Office>');
		expect(created.structuredContent).toMatchObject({ run: { payType: 'SEPANLCT' } });

		const started = await call('create-pay-run', { ...input, async: true });

		expect(started.isError).toBeFalsy();
		expect(body(requests[1])).toContain('<CreateRunAsync><createRunAsyncRequest><Office>1000</Office>');
	});

	it('modifies a run after reading it', async () => {
		const { call, requests } = await write(getRunInfo, modify);
		const result = await call('modify-pay-run', {
			payType: 'SEPANLCT',
			id: 12,
			summaries: [{ id: 2, included: false }],
		});

		expect(result.isError).toBeFalsy();
		expect(body(requests[1])).toContain(
			'<Modify><office>1000</office><payType>SEPANLCT</payType><runId>12</runId><touched>2</touched>' +
				'<modified>2026-11-10T09:16:30.157</modified><newSummaries>',
		);
		expect(result.structuredContent).toMatchObject({ version: { touched: expect.any(Number) } });
	});

	it('authorises with the given version, or reads the current one first', async () => {
		const { call, requests } = await write(authorize, getRunInfo, authorize);

		expect((await call('authorise-pay-run', { payType: 'SEPANLCT', id: 12, version })).isError).toBeFalsy();
		expect(body(requests[0])).toBe(
			'<Authorize><office>1000</office><payType>SEPANLCT</payType><runId>12</runId><touched>2</touched>' +
				'<modified>2026-11-10T09:16:30.157</modified></Authorize>',
		);

		expect((await call('authorise-pay-run', { payType: 'SEPANLCT', id: 12 })).isError).toBeFalsy();
		expect(body(requests[1])).toContain('<GetRunInfo>');
		expect(body(requests[2])).toContain('<Authorize>');
	});

	it('passes on why Twinfield refuses a step', async () => {
		const { call } = await write(authorizeError);
		const result = await call('authorise-pay-run', { payType: 'SEPANLCT', id: 12, version });

		expect(result.isError).toBe(true);
		expect(text(result)).toContain('PayAndCollectError');
		expect(JSON.stringify(result.content)).toContain('De betaalrun is gewijzigd door een andere gebruiker.');
		expect(JSON.stringify(result.content)).toContain('De betaalrun kan niet worden geautoriseerd.');
	});

	it('posts, also in the background', async () => {
		const { call, requests } = await write(post, postAsync);

		expect((await call('post-pay-run', { payType: 'SEPANLCT', id: 12, version })).isError).toBeFalsy();
		expect(body(requests[0])).toContain('<Post><office>1000</office><payType>SEPANLCT</payType><runId>12</runId>');

		expect((await call('post-pay-run', { payType: 'SEPANLCT', id: 12, version, async: true })).isError).toBeFalsy();
		expect(body(requests[1])).toContain('<PostAsync><office>1000</office>');
	});

	it('creates the files as text and finishes the run', async () => {
		const { call, requests } = await write(createFiles, finish);
		const files = await call('create-pay-run-files', {
			payType: 'SEPANLCT',
			id: 12,
			version,
			exportSettings: { FileType: 'production' },
		});

		expect(files.isError).toBeFalsy();
		expect(body(requests[0])).toContain(
			'<exportSettings><ArrayOfString><string>FileType</string><string>production</string></ArrayOfString></exportSettings>',
		);
		expect(files.structuredContent).toMatchObject({
			files: ['<?xml version="1.0"?><Document>1</Document>', '<?xml version="1.0"?><Document>2</Document>'],
			version: { touched: 3 },
		});

		expect((await call('finish-pay-run', { payType: 'SEPANLCT', id: 12, version })).isError).toBeFalsy();
		expect(body(requests[1])).toContain('<Finish><office>1000</office><payRunCode>SEPANLCT</payRunCode>');
	});
});
