import bankSave from '@solvebeam/twinfield-fixtures/soap/bank-transaction-save.xml?raw';
import cashSave from '@solvebeam/twinfield-fixtures/soap/cash-transaction-read.xml?raw';
import customerRead from '@solvebeam/twinfield-fixtures/soap/customer-read.xml?raw';
import customerSave from '@solvebeam/twinfield-fixtures/soap/customer-save.xml?raw';
import customerSaveError from '@solvebeam/twinfield-fixtures/soap/customer-save-error.xml?raw';
import journalSave from '@solvebeam/twinfield-fixtures/soap/journal-transaction-save.xml?raw';
import purchaseSave from '@solvebeam/twinfield-fixtures/soap/purchase-transaction-save.xml?raw';
import invoiceSave from '@solvebeam/twinfield-fixtures/soap/sales-invoice-save.xml?raw';
import salesSave from '@solvebeam/twinfield-fixtures/soap/sales-transaction-save.xml?raw';
import supplierRead from '@solvebeam/twinfield-fixtures/soap/supplier-read.xml?raw';
import supplierSave from '@solvebeam/twinfield-fixtures/soap/supplier-save.xml?raw';
import { describe, expect, it } from 'vitest';
import { connect, processXmlRequest, text, xmlEnvelope, xmlResponse } from './helpers.js';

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
		const tools = (await client.listTools()).tools;
		const annotations = Object.fromEntries(tools.map(({ name, annotations }) => [name, annotations]));

		for (const name of ['create-customer', 'create-supplier']) {
			expect(annotations[name], name).toMatchObject({ readOnlyHint: false, destructiveHint: false });
		}

		// Can post final or finalize, so never approved without asking.
		for (const name of ['create-purchase-transaction', 'create-sales-invoice', 'update-customer', 'update-supplier']) {
			expect(annotations[name], name).toMatchObject({ readOnlyHint: false, destructiveHint: true });
		}
	});
});

const journalSaveWithWarning = journalSave.replace(
	'&lt;date&gt;',
	'&lt;date msgtype="warning" msg="The date is in another period."&gt;',
);

const journal = {
	dayBook: 'MEMO',
	date: '2026-11-30',
	lines: [
		{ debitCredit: 'debit', dim1: '4008', value: '435.55' },
		{ debitCredit: 'credit', dim1: '4500', value: '435.55' },
	],
};

const allText = (result: { content: { type: string; text?: string }[] }) =>
	result.content.map((block) => block.text ?? '').join('\n');

describe('warnings of what Twinfield saved', () => {
	it('are passed on with the result', async () => {
		const { call } = await write(journalSaveWithWarning);
		const result = await call('create-journal-transaction', journal);

		expect(result.isError, text(result)).toBeUndefined();
		expect(result.structuredContent).toMatchObject({ number: 202600004 });
		expect(allText(result)).toContain('warning at transaction/header/date: The date is in another period.');
	});

	it('stay with their own call when calls run at the same time', async () => {
		const { call } = await write(journalSaveWithWarning, journalSave);
		const results = await Promise.all([
			call('create-journal-transaction', journal),
			call('create-journal-transaction', journal),
		]);
		const warned = results.filter((result) => allText(result).includes('The date is in another period.'));

		expect(warned).toHaveLength(1);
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

	it('books as provisional unless `final` is asked, whatever else the model sends', async () => {
		const { call, requests } = await write(purchaseSave);

		await call('create-purchase-transaction', { ...purchase, destiny: 'final', status: 'final', number: 202600001 });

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

	it('books a cash transaction', async () => {
		const { call, requests } = await write(cashSave);
		const result = await call('create-cash-transaction', {
			dayBook: 'KAS',
			account: '1000',
			date: '2026-11-03',
			lines: [{ debitCredit: 'debit', dim1: '4500', value: '12.50', description: 'Parking' }],
		});

		expect(result.isError, text(result)).toBeUndefined();
		expect(processXmlRequest(requests[0])).toContain('destiny="temporary"');
	});

	it('sends the performance of an ICT line and rounds VAT when asked', async () => {
		const { call, requests } = await write(salesSave);
		const { supplier: _supplier, ...invoice } = purchase;

		await call('create-sales-transaction', {
			...invoice,
			dayBook: 'VRK',
			customer: '1000',
			autoBalanceVat: true,
			lines: [{ dim1: '8000', value: '100.00', vatCode: 'ICT', vatValue: '0.00', performance: { type: 'goods' } }],
		});

		const request = processXmlRequest(requests[0]);

		expect(request).toContain('autobalancevat="true"');
		expect(request).toContain('<performancetype>goods</performancetype>');
	});

	it('says when Twinfield refused because of warnings', async () => {
		const refused = xmlEnvelope(
			'<transaction destiny="temporary" result="0"><header><office>1000</office><code>INK</code><date>20261109</date><invoicenumber msgtype="warning" msg="Invoice number F-2026-0044 is already used.">F-2026-0044</invoicenumber></header></transaction>',
		);
		const { call } = await write(refused);
		const result = await call('create-purchase-transaction', purchase);
		const messages = result.content.map((block) => (block.type === 'text' ? block.text : '')).join('\n');

		expect(result.isError).toBe(true);
		expect(messages).toContain(
			'warning at transaction/header/invoicenumber: Invoice number F-2026-0044 is already used.',
		);
		expect(messages).toContain('ignoreWarnings: true');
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
	it('makes a concept by default', async () => {
		const { call, requests } = await write(invoiceSave);
		const result = await call('create-sales-invoice', {
			invoiceType: 'FACTUUR',
			customer: '1000',
			lines: [{ article: '0', description: 'Delivery', unitPriceExcl: '25.00', vatCode: 'VH', dim1: '8020' }],
		});

		expect(result.isError, text(result)).toBeUndefined();
		expect(result.structuredContent).toMatchObject({ status: 'concept' });
		expect(processXmlRequest(requests[0])).toContain('<status>concept</status>');
	});

	it('only ignores warnings when asked', async () => {
		const { call, requests } = await write(invoiceSave, invoiceSave);
		const invoice = {
			invoiceType: 'FACTUUR',
			customer: '1000',
			period: '2026/11',
			lines: [{ article: '0', description: 'Delivery', unitPriceExcl: '25.00', vatCode: 'VH', dim1: '8020' }],
		};

		await call('create-sales-invoice', invoice);
		await call('create-sales-invoice', { ...invoice, ignoreWarnings: true });

		expect(processXmlRequest(requests[0])).not.toContain('raisewarning="false"');
		expect(processXmlRequest(requests[1])).toContain('raisewarning="false"');
	});
});

describe('customers and suppliers', () => {
	it('creates them with an address', async () => {
		const { call, requests } = await write(customerSave, supplierSave);
		const values = {
			name: 'New B.V.',
			financials: { dueDays: 30 },
			addresses: [{ field2: 'Main street 1', city: 'Garyp', country: 'NL' }],
		};

		expect((await call('create-customer', values)).structuredContent).toMatchObject({ code: '1006' });
		expect((await call('create-supplier', values)).structuredContent).toMatchObject({ code: '2010' });
		expect(processXmlRequest(requests[0])).toContain('<type>DEB</type>');
		expect(processXmlRequest(requests[1])).toContain('<type>CRD</type>');
		expect(processXmlRequest(requests[1])).toContain('<field2>Main street 1</field2>');
	});

	it('changes only what is given, and keeps the bank accounts when none are given', async () => {
		const { call, requests } = await write(customerRead, customerRead, customerSave);
		const result = await call('update-customer', { code: '1000', address: { city: 'Garyp' } });
		const request = processXmlRequest(requests[2]);

		expect(result.isError, text(result)).toBeUndefined();
		expect(request).toContain('<city>Garyp</city>');
		expect(request).toContain('<name>Example Trading &amp; Co B.V.</name>');
		// The bank account it had is sent back unchanged.
		expect(request).toContain('<iban>NL91ABNA0417164300</iban>');
	});

	it('changes a bank account only when given', async () => {
		const { call, requests } = await write(customerRead, customerSave);
		const result = await call('update-customer', {
			code: '1000',
			banks: [{ default: true, iban: 'NL20 INGB 0001 2345 67', ascription: 'Example Trading & Co B.V.' }],
		});
		const request = processXmlRequest(requests[1]);

		expect(result.isError, text(result)).toBeUndefined();
		expect(request).toContain('<iban>NL20INGB0001234567</iban>');
		expect(request).not.toContain('NL91ABNA0417164300');
	});

	it('changes a supplier', async () => {
		const { call, requests } = await write(supplierRead, supplierSave);
		const result = await call('update-supplier', { code: '2000', financials: { dueDays: 14 } });

		expect(result.isError, text(result)).toBeUndefined();
		expect(processXmlRequest(requests[1])).toContain('<duedays>14</duedays>');
	});

	it('passes on why Twinfield refused', async () => {
		const { call } = await write(customerSaveError);
		const result = await call('create-customer', { name: 'New B.V.' });

		expect(result.isError).toBe(true);
		expect(text(result)).toContain('ProcessXmlError');
	});
});
