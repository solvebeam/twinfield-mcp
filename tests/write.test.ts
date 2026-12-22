import bankSave from '@solvebeam/twinfield-fixtures/soap/bank-transaction-save.xml?raw';
import customerRead from '@solvebeam/twinfield-fixtures/soap/customer-read.xml?raw';
import customerSave from '@solvebeam/twinfield-fixtures/soap/customer-save.xml?raw';
import customerSaveError from '@solvebeam/twinfield-fixtures/soap/customer-save-error.xml?raw';
import journalSave from '@solvebeam/twinfield-fixtures/soap/journal-transaction-save.xml?raw';
import purchaseSave from '@solvebeam/twinfield-fixtures/soap/purchase-transaction-save.xml?raw';
import invoiceSave from '@solvebeam/twinfield-fixtures/soap/sales-invoice-save.xml?raw';
import salesSave from '@solvebeam/twinfield-fixtures/soap/sales-transaction-save.xml?raw';
import supplierSave from '@solvebeam/twinfield-fixtures/soap/supplier-save.xml?raw';
import { describe, expect, it } from 'vitest';
import { connect, processXmlRequest, text, xmlResponse } from './helpers.js';

const write = (...responses: string[]) =>
	connect({ write: true, defaultOffice: '1000', responses: responses.map((xml) => xmlResponse(xml)) });

const purchase = {
	dayBook: 'INK',
	supplier: '2000',
	invoiceNumber: 'F-2026-0044',
	date: '2026-11-09',
	dueDate: '2026-12-09',
	lines: [{ dim1: '4500', value: '100.00', vatCode: 'IH', vatValue: '21.00', description: 'Hosting' }],
};

describe('write tools', () => {
	it('are off by default', async () => {
		const { client, call, requests } = await connect({ defaultOffice: '1000' });
		const { tools } = await client.listTools();

		expect(tools.some(({ name }) => /^(create|update)-/.test(name))).toBe(false);
		expect(client.getInstructions()).toContain('read-only');
		await expect(call('create-purchase-transaction', purchase)).rejects.toThrow();
		expect(requests).toHaveLength(0);
	});

	it('say what they do in their annotations', async () => {
		const { client } = await write();
		const tools = (await client.listTools()).tools.filter(({ name }) => /^(create|update)-/.test(name));

		expect(tools.map(({ name }) => name).sort()).toEqual([
			'create-bank-transaction',
			'create-cash-transaction',
			'create-customer',
			'create-journal-transaction',
			'create-purchase-transaction',
			'create-sales-invoice',
			'create-sales-transaction',
			'create-supplier',
			'update-customer',
			'update-supplier',
		]);

		for (const { name, annotations, description } of tools) {
			expect(annotations?.readOnlyHint, name).toBe(false);
			expect(annotations?.destructiveHint, name).toBe(name.startsWith('update-'));
			expect(description, name).toContain('wait until they agree');
		}
	});
});

describe('transactions', () => {
	it('books a purchase invoice as provisional, with the total calculated', async () => {
		const { call, requests } = await write(purchaseSave);
		const result = await call('create-purchase-transaction', purchase);
		const request = processXmlRequest(requests[0]);

		expect(result.isError, text(result)).toBeUndefined();
		expect(result.structuredContent).toMatchObject({ dayBook: 'INK', number: 202600014, status: 'provisional' });
		expect(request).toContain('destiny="temporary"');
		expect(request).toContain('<dim2>2000</dim2><debitcredit>credit</debitcredit><value>121.00</value>');
	});

	it('never books as final, whatever the model sends', async () => {
		const { call, requests } = await write(purchaseSave);

		await call('create-purchase-transaction', { ...purchase, final: true, destiny: 'final', number: 202600001 });

		const request = processXmlRequest(requests[0]);

		expect(request).toContain('destiny="temporary"');
		expect(request).not.toContain('final');
		expect(request).not.toContain('202600001');
	});

	it('only ignores warnings when asked', async () => {
		const { call, requests } = await write(purchaseSave, purchaseSave);

		await call('create-purchase-transaction', purchase);
		await call('create-purchase-transaction', { ...purchase, ignoreWarnings: true });

		expect(processXmlRequest(requests[0])).not.toContain('raisewarning="false"');
		expect(processXmlRequest(requests[1])).toContain('raisewarning="false"');
	});

	it('books sales, journal and bank transactions', async () => {
		const { call, requests } = await write(salesSave, journalSave, bankSave);
		const { supplier: _supplier, ...invoice } = purchase;
		const results = [
			await call('create-sales-transaction', { ...invoice, dayBook: 'VRK', customer: '1000' }),
			await call('create-journal-transaction', {
				dayBook: 'MEMO',
				date: '2026-11-30',
				lines: [
					{ debitCredit: 'debit', dim1: '4008', value: '435.55' },
					{ debitCredit: 'credit', dim1: '4500', value: '435.55' },
				],
			}),
			await call('create-bank-transaction', {
				dayBook: 'BNK',
				account: '1010',
				date: '2026-11-03',
				startValue: '1397.46',
				lines: [{ debitCredit: 'credit', dim1: '1300', dim2: '1000', value: '121.00' }],
			}),
		];

		for (const result of results) {
			expect(result.isError, text(result)).toBeUndefined();
		}

		expect(processXmlRequest(requests[2])).toContain('<closevalue>1518.46</closevalue>');
	});

	it('refuses a journal entry that does not balance before anything is sent', async () => {
		const { call, requests } = await write();
		const result = await call('create-journal-transaction', {
			dayBook: 'MEMO',
			date: '2026-11-30',
			lines: [
				{ debitCredit: 'debit', dim1: '4008', value: '100.00' },
				{ debitCredit: 'credit', dim1: '4500', value: '90.00' },
			],
		});

		expect(result.isError).toBe(true);
		expect(requests).toHaveLength(0);
	});
});

describe('sales invoices', () => {
	it('makes a concept, whatever the model sends', async () => {
		const { call, requests } = await write(invoiceSave);
		const result = await call('create-sales-invoice', {
			invoiceType: 'FACTUUR',
			customer: '1000',
			status: 'final',
			lines: [{ article: '0', description: 'Delivery', unitPriceExcl: '25.00', vatCode: 'VH', dim1: '8020' }],
		});

		expect(result.isError, text(result)).toBeUndefined();
		expect(result.structuredContent).toMatchObject({ status: 'concept' });
		expect(processXmlRequest(requests[0])).toContain('<status>concept</status>');
	});
});

describe('customers and suppliers', () => {
	it('creates them with an address', async () => {
		const { call, requests } = await write(customerSave, supplierSave);
		const values = {
			name: 'New B.V.',
			dueDays: 30,
			address: { street: 'Main street 1', city: 'Garyp', country: 'NL' },
		};

		expect((await call('create-customer', values)).structuredContent).toMatchObject({ code: '1006' });
		expect((await call('create-supplier', values)).structuredContent).toMatchObject({ code: '2010' });
		expect(processXmlRequest(requests[0])).toContain('<type>DEB</type>');
		expect(processXmlRequest(requests[1])).toContain('<type>CRD</type>');
		expect(processXmlRequest(requests[1])).toContain('<field2>Main street 1</field2>');
	});

	it('changes only what is given, and never a bank account', async () => {
		const { call, requests } = await write(customerRead, customerRead, customerSave);
		const result = await call('update-customer', {
			code: '1000',
			address: { city: 'Garyp' },
			banks: [{ iban: 'NL20INGB0001234567' }],
			iban: 'NL20INGB0001234567',
		});
		const request = processXmlRequest(requests[2]);

		expect(result.isError, text(result)).toBeUndefined();
		expect(request).toContain('<city>Garyp</city>');
		expect(request).toContain('<name>Example Trading &amp; Co B.V.</name>');
		expect(request).not.toContain('NL20INGB0001234567');
		// The bank account it had is sent back unchanged.
		expect(request).toContain('<iban>NL91ABNA0417164300</iban>');
	});

	it('passes on why Twinfield refused', async () => {
		const { call } = await write(customerSaveError);
		const result = await call('create-customer', { name: 'New B.V.' });

		expect(result.isError).toBe(true);
		expect(text(result)).toContain('ProcessXmlError');
	});
});
