import currencyDelete from '@solvebeam/twinfield-fixtures/soap/currency-delete.xml?raw';
import currencyRead from '@solvebeam/twinfield-fixtures/soap/currency-read.xml?raw';
import finderCurrencies from '@solvebeam/twinfield-fixtures/soap/finder-currencies.xml?raw';
import finderCurrenciesUsd from '@solvebeam/twinfield-fixtures/soap/finder-currencies-usd.xml?raw';
import finderUsers from '@solvebeam/twinfield-fixtures/soap/finder-users.xml?raw';
import periodPeriods from '@solvebeam/twinfield-fixtures/soap/period-periods.xml?raw';
import periodProcess from '@solvebeam/twinfield-fixtures/soap/period-process.xml?raw';
import userDelete from '@solvebeam/twinfield-fixtures/soap/user-delete.xml?raw';
import userRead from '@solvebeam/twinfield-fixtures/soap/user-read.xml?raw';
import userSave from '@solvebeam/twinfield-fixtures/soap/user-save.xml?raw';
import { describe, expect, it } from 'vitest';
import { connect, processXmlRequest, text, xmlResponse } from './helpers.js';

const respond = (write: boolean, ...responses: string[]) =>
	connect({ write, defaultOffice: '1000', responses: responses.map((xml) => xmlResponse(xml)) });

const writeTools = [
	'create-user',
	'update-user',
	'delete-user',
	'activate-user',
	'create-currency',
	'update-currency',
	'delete-currency',
	'create-year',
	'change-period-end-date',
	'rename-period',
	'open-period',
	'close-period',
	'reset-years',
	'delete-year',
];

describe('admin tools', () => {
	it('only read without write', async () => {
		const { client } = await connect({ toolsets: ['admin'] });
		const names = (await client.listTools()).tools.map(({ name }) => name);

		for (const name of ['search-users', 'get-user', 'search-currencies', 'get-currency', 'get-period']) {
			expect(names, name).toContain(name);
		}

		for (const name of writeTools) {
			expect(names, name).not.toContain(name);
		}
	});

	it('has the write tools with write, irreversible ones marked', async () => {
		const { client } = await respond(true);
		const tools = (await client.listTools()).tools;

		for (const name of writeTools) {
			expect(
				tools.some((tool) => tool.name === name),
				name,
			).toBe(true);
		}

		for (const name of ['delete-user', 'delete-currency', 'reset-years', 'delete-year']) {
			const tool = tools.find((item) => item.name === name);

			expect(tool?.annotations?.destructiveHint, name).toBe(true);
			expect(tool?.description, name).toContain('cannot be undone');
		}

		const close = tools.find((item) => item.name === 'close-period');

		expect(close?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true, idempotentHint: true });
		expect(close?.description).not.toContain('cannot be undone');
	});

	it('searches users and reads one', async () => {
		const { call, requests } = await respond(false, finderUsers, userRead);
		const search = await call('search-users', {});

		expect(search.structuredContent).toMatchObject({ items: [{ code: 'ADMIN' }, { code: 'JDOE' }] });
		expect(requests[0]).toContain('<type>USR</type>');

		const user = await call('get-user', { code: 'JDOE' });

		expect(user.isError, text(user)).toBeUndefined();
		expect(user.structuredContent).toMatchObject({ code: 'JDOE', name: 'John Doe' });
		expect(user.structuredContent).not.toHaveProperty('organisation');
	});

	it('reads the logged-in user without a code', async () => {
		const { call, requests } = await respond(false, userRead);

		await call('get-user', {});

		expect(processXmlRequest(requests[0])).toContain('<code>JDOE</code>');
	});

	it('updates a user with the changes', async () => {
		const { call, requests } = await respond(true, userRead, userSave, userRead);
		const result = await call('update-user', { code: 'JDOE', weekHours: 32 });

		expect(result.isError, text(result)).toBeUndefined();
		expect(processXmlRequest(requests[1])).toContain('<weekhours>32</weekhours>');
	});

	it('deletes a user with a reason', async () => {
		const { call, requests } = await respond(true, userDelete);
		const result = await call('delete-user', { code: 'JDOE', reason: 'noLongerOperative', comment: 'Left' });

		expect(result.structuredContent).toEqual({ code: 'JDOE', result: 'deleted' });
		expect(processXmlRequest(requests[0])).toContain(
			'<deletereason><code>nolongeroperative</code><comment>Left</comment></deletereason>',
		);
	});

	it('searches and reads currencies', async () => {
		const { call, requests } = await respond(false, finderCurrencies, finderCurrenciesUsd, currencyRead);

		expect((await call('search-currencies', {})).isError).toBeUndefined();
		expect(requests[0]).toContain('<type>CUR</type>');

		const currency = await call('get-currency', { code: 'USD' });

		expect(currency.isError, text(currency)).toBeUndefined();
		expect(currency.structuredContent).toMatchObject({ code: 'USD', name: 'US dollar' });
	});

	it('deletes a currency', async () => {
		const { call, requests } = await respond(true, finderCurrenciesUsd, currencyDelete);
		const result = await call('delete-currency', { code: 'USD' });

		expect(result.isError, text(result)).toBeUndefined();
		expect(processXmlRequest(requests[1])).toContain('<currency status="deleted">');
	});

	it('reads a period', async () => {
		const { call, requests } = await respond(false, periodPeriods);
		const result = await call('get-period', { period: '2025/01' });

		expect(result.isError, text(result)).toBeUndefined();
		expect(result.structuredContent).toMatchObject({ period: { year: 2025, number: 1 }, open: false });
		expect(requests[0]).toContain('GetPeriods');
	});

	it('closes a period and creates a year', async () => {
		const { call, requests } = await respond(true, periodProcess, periodProcess);

		expect((await call('close-period', { period: '2025/01' })).isError).toBeUndefined();
		expect(requests[0]).toContain('ClosePeriod');
		expect(requests[0]).toMatch(/PeriodNumber>1<.*Year>2025</);

		expect((await call('create-year', { numberOfPeriods: 12 })).isError).toBeUndefined();
		expect(requests[1]).toMatch(/CreateYear.*NumberOfPeriods>12</);
	});
});
