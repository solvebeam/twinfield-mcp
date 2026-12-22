import psd2 from '@solvebeam/twinfield-fixtures/rest/bank-feeds-psd2.json?raw';
import bankBookGet from '@solvebeam/twinfield-fixtures/soap/bankbook-get.xml?raw';
import bankBookProcess from '@solvebeam/twinfield-fixtures/soap/bankbook-process.xml?raw';
import cashBookGet from '@solvebeam/twinfield-fixtures/soap/cashbook-get.xml?raw';
import cashBookProcess from '@solvebeam/twinfield-fixtures/soap/cashbook-process.xml?raw';
import created from '@solvebeam/twinfield-fixtures/soap/electronic-bank-statement-create.xml?raw';
import createFailed from '@solvebeam/twinfield-fixtures/soap/electronic-bank-statement-create-failed.xml?raw';
import createdMany from '@solvebeam/twinfield-fixtures/soap/electronic-bank-statement-create-many.xml?raw';
import statementsList from '@solvebeam/twinfield-fixtures/soap/electronic-bank-statements-list.xml?raw';
import finderBankBooks from '@solvebeam/twinfield-fixtures/soap/finder-bank-books.xml?raw';
import finderCashBooks from '@solvebeam/twinfield-fixtures/soap/finder-cash-books.xml?raw';
import officesPage1 from '@solvebeam/twinfield-fixtures/soap/finder-offices-with-id-page-1.xml?raw';
import officesPage2 from '@solvebeam/twinfield-fixtures/soap/finder-offices-with-id-page-2.xml?raw';
import { describe, expect, it } from 'vitest';
import { connect, processXmlRequest, xmlResponse } from './helpers.js';

const json = (body: string): Response =>
	new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } });

const writeTools = [
	'import-bank-statements',
	'create-bank-book',
	'update-bank-book',
	'change-bank-book-bank-account',
	'create-cash-book',
	'update-cash-book',
];

const statement = {
	iban: 'NL91ABNA0417164300',
	date: '2026-11-09',
	number: 2,
	startValue: '7.68',
	closeValue: '151.18',
	lines: [
		{
			debitCredit: 'credit',
			value: '151.00',
			description: 'Invoice 2026-0042',
			contraIban: 'NL20INGB0001234567',
			type: 'N100',
		},
		{ debitCredit: 'debit', value: '7.50', description: 'Bank costs', type: 'N999' },
	],
};

/** The Command & Query type of a request. */
const commandType = (body: string | undefined): string | undefined => /i:type="a:(\w+)"/.exec(body ?? '')?.[1];

describe('banking tools', () => {
	it('has only the read tools without write', async () => {
		const { client } = await connect({ defaultOffice: '1000' });
		const names = (await client.listTools()).tools.map(({ name }) => name);

		expect(names).toEqual(
			expect.arrayContaining([
				'list-bank-statements',
				'list-bank-statements-by-creation-date',
				'list-psd2-bank-feeds',
				'search-bank-books',
				'get-bank-book',
				'search-cash-books',
				'get-cash-book',
			]),
		);

		for (const name of writeTools) {
			expect(names).not.toContain(name);
		}
	});

	it('marks the write tools', async () => {
		const { client } = await connect({ write: true, defaultOffice: '1000' });
		const tools = (await client.listTools()).tools.filter(({ name }) => writeTools.includes(name));

		expect(tools).toHaveLength(writeTools.length);

		for (const { name, annotations, description } of tools) {
			expect(annotations?.readOnlyHint, name).toBe(false);
			expect(annotations?.destructiveHint, name).toBe(!name.startsWith('create-'));
			expect(description, name).toContain('wait until they agree');
		}

		const irreversible = tools.filter(({ description }) => description?.includes('cannot be undone'));

		expect(irreversible.map(({ name }) => name).sort()).toEqual([
			'change-bank-book-bank-account',
			'import-bank-statements',
		]);
	});

	it('lists bank statements without the company', async () => {
		const { call, requests } = await connect({ defaultOffice: '1000', responses: [xmlResponse(statementsList)] });
		const result = await call('list-bank-statements', { from: '2026-11-01', to: '2026-11-30' });
		const content = result.structuredContent as { statements: Record<string, unknown>[] };

		expect(result.isError).toBeFalsy();
		expect(requests[0]).toContain('GetBankStatements');
		expect(requests[0]).toContain('2026-11-01T00:00:00');
		expect(content.statements[0]).toMatchObject({ bankBook: 'GWPO' });
		expect(content.statements[0]).not.toHaveProperty('company');
	});

	it('lists bank statements by creation date', async () => {
		const { call, requests } = await connect({ defaultOffice: '1000', responses: [xmlResponse(statementsList)] });
		const result = await call('list-bank-statements-by-creation-date', { from: '2026-11-01T08:00:00' });

		expect(result.isError).toBeFalsy();
		expect(requests[0]).toContain('GetBankStatementsByCreationDate');
		expect(requests[0]).toContain('2026-11-01T08:00:00');
	});

	it('lists PSD2 feeds', async () => {
		const { call } = await connect({
			defaultOffice: '1000',
			responses: [xmlResponse(officesPage1), xmlResponse(officesPage2), json(psd2)],
		});
		const result = await call('list-psd2-bank-feeds', { allCompanies: true, expiresTo: '2026-12-31T00:00:00Z' });

		expect(result.isError).toBeFalsy();
		expect(result.structuredContent).toMatchObject({
			total: 1,
			items: [{ account: { iban: 'NL91ABNA0417164300' } }],
		});
	});

	it('searches and reads bank and cash books', async () => {
		const { call, requests } = await connect({
			defaultOffice: '1000',
			responses: [
				xmlResponse(finderBankBooks),
				xmlResponse(bankBookGet),
				xmlResponse(finderCashBooks),
				xmlResponse(cashBookGet),
			],
		});

		const banks = await call('search-bank-books', { pattern: 'I*' });

		expect(requests[0]).toContain('<string>banktype</string><string>0</string>');
		expect((banks.structuredContent as { items: unknown[] }).items[0]).toEqual({
			code: expect.any(String),
			name: expect.any(String),
		});

		const bank = await call('get-bank-book', { code: 'ING' });

		expect(commandType(requests[1])).toBe('GetBankBook');
		expect(bank.structuredContent).toMatchObject({ code: 'ING', bankAccount: { iban: 'NL45INGB0003255112' } });
		expect(bank.structuredContent).not.toHaveProperty('company');

		await call('search-cash-books', {});
		expect(requests[2]).toContain('<string>banktype</string><string>1</string>');

		const cash = await call('get-cash-book', { code: 'KAS' });

		expect(commandType(requests[3])).toBe('GetCashBook');
		expect(cash.structuredContent).toMatchObject({ code: 'KAS' });
	});

	it('imports one statement', async () => {
		const { call, requests } = await connect({ write: true, defaultOffice: '1000', responses: [xmlResponse(created)] });
		const result = await call('import-bank-statements', { statements: [statement] });

		expect(result.isError).toBeFalsy();
		expect(processXmlRequest(requests[0])).toMatch(
			/^<statements importduplicate="0"><statement target="electronicstatements"><iban>NL91ABNA0417164300<\/iban>/,
		);
		expect(result.structuredContent).toMatchObject({
			results: [{ status: 'created', index: 0, statement: { bankBook: 'BNK', number: 2 }, warnings: [] }],
		});
	});

	it('reports a refused statement with its errors', async () => {
		const { call } = await connect({ write: true, defaultOffice: '1000', responses: [xmlResponse(createFailed)] });
		const result = await call('import-bank-statements', { statements: [statement] });
		const content = result.structuredContent as { results: { status: string; errors: { text: string }[] }[] };

		expect(result.isError).toBeFalsy();
		expect(content.results[0]?.status).toBe('failed');
		expect(content.results[0]?.errors.length).toBeGreaterThan(0);
		expect(content.results[0]?.errors[0]?.text).not.toBe('');
	});

	it('imports several statements and reports each', async () => {
		const { call } = await connect({ write: true, defaultOffice: '1000', responses: [xmlResponse(createdMany)] });
		const refused = {
			iban: 'NL02ABNA0123456789',
			date: '2026-11-09',
			lines: [{ debitCredit: 'credit', value: '10.00', description: 'Payment' }],
		};
		const result = await call('import-bank-statements', { statements: [statement, refused] });

		expect(result.isError).toBeFalsy();
		expect(result.structuredContent).toMatchObject({
			results: [
				{ status: 'created', index: 0 },
				{ status: 'failed', index: 1 },
			],
		});
	});

	it('creates and updates bank and cash books', async () => {
		const { call, requests } = await connect({
			write: true,
			defaultOffice: '1000',
			responses: [
				xmlResponse(bankBookProcess),
				xmlResponse(bankBookGet),
				xmlResponse(bankBookGet),
				xmlResponse(bankBookProcess),
				xmlResponse(bankBookGet),
				xmlResponse(cashBookProcess),
				xmlResponse(cashBookGet),
				xmlResponse(cashBookGet),
				xmlResponse(cashBookProcess),
				xmlResponse(cashBookGet),
			],
		});

		const createdBank = await call('create-bank-book', {
			code: 'ING',
			name: 'ING',
			generalLedgerAccount: '1100',
			bankAccount: { iban: 'NL45 INGB 0003 2551 12' },
		});

		expect(createdBank.isError).toBeFalsy();
		expect(commandType(requests[0])).toBe('CreateBankBook');
		expect(requests[0]).toContain('<a:Iban>NL45INGB0003255112</a:Iban>');

		await call('update-bank-book', { code: 'ING', name: 'ING zakelijk' });
		expect(requests.slice(2, 5).map(commandType)).toEqual(['GetBankBook', 'ChangeBankBookName', 'GetBankBook']);

		const createdCash = await call('create-cash-book', { code: 'KAS', name: 'Kas' });

		expect(createdCash.isError).toBeFalsy();
		expect(commandType(requests[5])).toBe('CreateCashBook');

		const updatedCash = await call('update-cash-book', { code: 'KAS', shortName: null });

		expect(updatedCash.isError).toBeFalsy();
		expect(requests.slice(7).map(commandType)).toEqual(['GetCashBook', 'ChangeCashBookShortName', 'GetCashBook']);
		expect(requests[8]).toContain('<a:ShortName i:nil="true"/>');
	});

	it('changes the bank account of a bank book, merged or replaced', async () => {
		const { call, requests } = await connect({
			write: true,
			defaultOffice: '1000',
			responses: [
				xmlResponse(bankBookGet),
				xmlResponse(bankBookProcess),
				xmlResponse(bankBookGet),
				xmlResponse(bankBookProcess),
				xmlResponse(bankBookGet),
			],
		});

		await call('change-bank-book-bank-account', { code: 'ING', bankAccount: { referenceNumber: 'REF' } });
		expect(requests.slice(0, 3).map(commandType)).toEqual(['GetBankBook', 'ChangeBankBookBankAccount', 'GetBankBook']);
		expect(requests[1]).toContain('<a:Iban>NL45INGB0003255112</a:Iban>');

		await call('change-bank-book-bank-account', {
			code: 'ING',
			bankAccount: { iban: 'NL45INGB0003255112' },
			replace: true,
		});
		expect(requests.slice(3).map(commandType)).toEqual(['ChangeBankBookBankAccount', 'GetBankBook']);
		expect(requests[3]).toContain('<a:Name i:nil="true"/>');
	});
});
