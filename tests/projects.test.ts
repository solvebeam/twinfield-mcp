import activityDelete from '@solvebeam/twinfield-fixtures/soap/activity-delete.xml?raw';
import finderProjects from '@solvebeam/twinfield-fixtures/soap/finder-projects.xml?raw';
import finderRates from '@solvebeam/twinfield-fixtures/soap/finder-rates.xml?raw';
import projectRead from '@solvebeam/twinfield-fixtures/soap/project-read.xml?raw';
import projectNotFound from '@solvebeam/twinfield-fixtures/soap/project-read-not-found.xml?raw';
import projectSave from '@solvebeam/twinfield-fixtures/soap/project-save.xml?raw';
import rateRead from '@solvebeam/twinfield-fixtures/soap/rate-read.xml?raw';
import rateNotFound from '@solvebeam/twinfield-fixtures/soap/rate-read-not-found.xml?raw';
import rateSave from '@solvebeam/twinfield-fixtures/soap/rate-save.xml?raw';
import timeEntrySave from '@solvebeam/twinfield-fixtures/soap/time-entry-save.xml?raw';
import timeEntrySaveMany from '@solvebeam/twinfield-fixtures/soap/time-entry-save-many.xml?raw';
import { describe, expect, it } from 'vitest';
import { connect, processXmlRequest, text, xmlResponse } from './helpers.js';

const respond = (write: boolean, ...responses: string[]) =>
	connect({ write, defaultOffice: '1000', responses: responses.map((xml) => xmlResponse(xml)) });

const writeTools = [
	'create-project',
	'update-project',
	'delete-project',
	'activate-project',
	'create-activity',
	'update-activity',
	'delete-activity',
	'activate-activity',
	'create-rate',
	'update-rate',
	'delete-rate',
	'activate-rate',
	'create-time-entries',
];

describe('project tools', () => {
	it('only read without write', async () => {
		const { client } = await connect({ toolsets: ['projects'] });
		const names = (await client.listTools()).tools.map(({ name }) => name);

		for (const name of [
			'search-projects',
			'get-project',
			'search-activities',
			'get-activity',
			'search-rates',
			'get-rate',
		]) {
			expect(names, name).toContain(name);
		}

		for (const name of writeTools) {
			expect(names, name).not.toContain(name);
		}
	});

	it('has the write tools with write', async () => {
		const { client } = await respond(true);
		const names = (await client.listTools()).tools.map(({ name }) => name);

		for (const name of writeTools) {
			expect(names, name).toContain(name);
		}
	});

	it('searches projects', async () => {
		const { call, requests } = await respond(false, finderProjects);
		const result = await call('search-projects', { pattern: 'P*', field: 'code', limit: 10 });

		expect(result.isError, text(result)).toBeUndefined();
		expect(result.structuredContent).toMatchObject({ totalRows: 2, items: [{ code: 'P0001' }, { code: 'P0002' }] });
		expect(requests[0]).toContain('<string>dimtype</string><string>PRJ</string>');
		expect(requests[0]).toContain('<pattern>P*</pattern>');
	});

	it('reads a project without the company', async () => {
		const { call } = await respond(false, projectRead);
		const result = await call('get-project', { code: 'P0001' });

		expect(result.isError, text(result)).toBeUndefined();
		expect(result.structuredContent).toMatchObject({ code: 'P0001' });
		expect(result.structuredContent).not.toHaveProperty('company');
	});

	it('creates a project after checking the code is free', async () => {
		const { call, requests } = await respond(true, projectNotFound, projectSave);
		const result = await call('create-project', {
			code: 'P0100',
			name: 'Website redesign',
			customer: { code: '1010', change: 'disallow' },
			billable: true,
		});
		const request = processXmlRequest(requests[1]);

		expect(result.isError, text(result)).toBeUndefined();
		expect(request).toContain('<type>PRJ</type><code>P0100</code><name>Website redesign</name>');
		expect(request).toContain('<customer locked="true" inherit="false">1010</customer>');
	});

	it('updates a project, keeping the rest', async () => {
		const { call, requests } = await respond(true, projectRead, projectSave);
		const result = await call('update-project', { code: 'P0001', validTill: '2026-12-31' });

		expect(result.isError, text(result)).toBeUndefined();
		expect(processXmlRequest(requests[1])).toContain('<validtill>20261231</validtill>');
	});

	it('deletes an activity', async () => {
		const { call, requests } = await respond(true, activityDelete);
		const result = await call('delete-activity', { code: 'A100' });

		expect(result.structuredContent).toEqual({ code: 'A100', result: 'deleted' });
		expect(processXmlRequest(requests[0])).toContain('status="deleted"');
	});

	it('searches and reads rates', async () => {
		const { call, requests } = await respond(false, finderRates, rateRead);

		expect((await call('search-rates', { type: 'time' })).isError).toBeUndefined();
		expect(requests[0]).toContain('<type>TRT</type>');

		const rate = await call('get-rate', { code: 'CONSULT' });

		expect(rate.structuredContent).toMatchObject({ code: 'CONSULT' });
		expect(processXmlRequest(requests[1])).toContain('<type>projectrate</type>');
	});

	it('creates a rate and changes its price from a date', async () => {
		const created = await respond(true, rateNotFound, rateSave, rateRead);
		const result = await created.call('create-rate', {
			code: 'KM',
			name: 'Kilometres',
			type: 'quantity',
			prices: [{ from: '2026-01-01', internal: '0.15', external: '0.23' }],
		});

		expect(result.isError, text(result)).toBeUndefined();
		expect(processXmlRequest(created.requests[1])).toContain('<code>KM</code><name>Kilometres</name>');

		const updated = await respond(true, rateRead, rateSave, rateRead);
		const update = await updated.call('update-rate', {
			code: 'CONSULT',
			newPrice: { from: '2027-01-01', internal: '60', external: '105' },
		});

		expect(update.isError, text(update)).toBeUndefined();
		expect(processXmlRequest(updated.requests[1])).toContain(
			'<begindate>20270101</begindate><enddate>29991231</enddate><internalrate>60.0000</internalrate>',
		);
	});

	it('books one time entry', async () => {
		const { call, requests } = await respond(true, timeEntrySave);
		const result = await call('create-time-entries', {
			entries: [
				{
					type: 'direct',
					user: 'JDOE',
					date: '2026-11-10',
					project: 'P0099',
					activity: 'A010',
					lines: [{ type: 'time', duration: 240, description: 'Deploy' }],
				},
			],
		});
		const request = processXmlRequest(requests[0]);

		expect(result.isError, text(result)).toBeUndefined();
		expect(result.structuredContent).toMatchObject({
			allSaved: true,
			results: [{ index: 0, saved: true, timeEntry: { type: 'direct' } }],
		});
		expect(request).toContain('<code>DIRECT</code><user>JDOE</user><date>20261110</date><prj1>P0099</prj1>');
		expect(request).toContain('<line type="TIME"><duration>240</duration><description>Deploy</description></line>');
	});

	it('books many time entries and says which failed', async () => {
		const entry = {
			type: 'direct',
			user: 'JDOE',
			date: '2026-11-10',
			project: 'P0099',
			activity: 'A010',
			lines: [{ type: 'time', duration: 60 }],
		};
		const { call } = await respond(true, timeEntrySaveMany);
		const result = await call('create-time-entries', { entries: [entry, { ...entry, user: 'NOPE' }] });

		expect(result.isError, text(result)).toBeUndefined();
		expect(result.structuredContent).toMatchObject({
			allSaved: false,
			results: [
				{ index: 0, saved: true },
				{ index: 1, saved: false },
			],
		});
	});
});
