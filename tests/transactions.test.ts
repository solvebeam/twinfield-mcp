import bankSave from '@solvebeam/twinfield-fixtures/soap/bank-transaction-save.xml?raw';
import deleted from '@solvebeam/twinfield-fixtures/soap/deleted-transactions.xml?raw';
import openInvoices from '@solvebeam/twinfield-fixtures/soap/finder-open-invoices.xml?raw';
import journalPost from '@solvebeam/twinfield-fixtures/soap/journal-transaction-post.xml?raw';
import purchaseChangePayStatus from '@solvebeam/twinfield-fixtures/soap/purchase-transaction-change-pay-status.xml?raw';
import reversalGet from '@solvebeam/twinfield-fixtures/soap/reversal-transaction-get.xml?raw';
import reversalPostFinal from '@solvebeam/twinfield-fixtures/soap/reversal-transaction-post-final.xml?raw';
import reversalPostProvisional from '@solvebeam/twinfield-fixtures/soap/reversal-transaction-post-provisional.xml?raw';
import reversalUndo from '@solvebeam/twinfield-fixtures/soap/reversal-transaction-undo.xml?raw';
import salesChangePayStatus from '@solvebeam/twinfield-fixtures/soap/sales-transaction-change-pay-status.xml?raw';
import salesDelete from '@solvebeam/twinfield-fixtures/soap/sales-transaction-delete.xml?raw';
import salesRead from '@solvebeam/twinfield-fixtures/soap/sales-transaction-read.xml?raw';
import salesCreditNote from '@solvebeam/twinfield-fixtures/soap/sales-transaction-read-credit-note.xml?raw';
import salesSave from '@solvebeam/twinfield-fixtures/soap/sales-transaction-save.xml?raw';
import spreadGet from '@solvebeam/twinfield-fixtures/soap/spread-transaction-get.xml?raw';
import spreadPostFinalByLines from '@solvebeam/twinfield-fixtures/soap/spread-transaction-post-final-by-lines.xml?raw';
import spreadPostProvisional from '@solvebeam/twinfield-fixtures/soap/spread-transaction-post-provisional.xml?raw';
import spreadUndo from '@solvebeam/twinfield-fixtures/soap/spread-transaction-undo.xml?raw';
import blockedValue from '@solvebeam/twinfield-fixtures/soap/transaction-blocked-value-process.xml?raw';
import { describe, expect, it } from 'vitest';
import { connect, processXmlRequest, text, xmlResponse } from './helpers.js';

const respond = (write: boolean, ...responses: string[]) =>
	connect({ write, defaultOffice: '1000', responses: responses.map((xml) => xmlResponse(xml)) });

const writeTools = [
	'create-bank-transaction',
	'create-cash-transaction',
	'create-journal-transaction',
	'create-purchase-transaction',
	'create-sales-transaction',
	'delete-transaction',
	'post-transaction',
	'register-blocked-value',
	'reverse-final-transaction',
	'set-provisional-reversal',
	'set-transaction-pay-status',
	'spread-final-transaction',
	'spread-provisional-transaction',
	'undo-reversal',
	'undo-spread',
	'unregister-blocked-value',
	'update-transaction',
];

const readTools = ['get-reversal', 'get-spread', 'get-transaction', 'list-deleted-transactions', 'list-open-invoices'];

describe('transaction tools', () => {
	it('only have the write tools with write', async () => {
		const readOnly = (await (await respond(false)).client.listTools()).tools.map(({ name }) => name);
		const all = (await (await respond(true)).client.listTools()).tools;

		for (const name of readTools) {
			expect(readOnly, name).toContain(name);
		}

		for (const name of writeTools) {
			expect(readOnly, name).not.toContain(name);

			const tool = all.find((tool) => tool.name === name);

			expect(tool, name).toBeDefined();
			expect(tool?.annotations?.readOnlyHint, name).toBe(false);
			expect(tool?.description, name).toContain('wait until they agree');
		}

		for (const name of [
			'post-transaction',
			'delete-transaction',
			'reverse-final-transaction',
			'spread-final-transaction',
		]) {
			const tool = all.find((tool) => tool.name === name);

			expect(tool?.annotations?.destructiveHint, name).toBe(true);
			expect(tool?.description, name).toContain('cannot be undone');
		}
	});

	it('reads a transaction', async () => {
		const { call, requests } = await respond(false, salesRead);
		const result = await call('get-transaction', { kind: 'sales', dayBook: 'VRK', number: 202600012 });

		expect(result.isError, text(result)).toBeUndefined();
		expect(result.structuredContent).toMatchObject({
			dayBook: 'VRK',
			number: 202600012,
			status: 'final',
			invoiceNumber: '2026-0042',
			customer: { code: '1000' },
		});
		expect(result.structuredContent).not.toHaveProperty('company');
		expect(processXmlRequest(requests[0])).toContain('<type>transaction</type>');
	});

	it('lists open invoices of a customer', async () => {
		const { call, requests } = await respond(false, openInvoices);
		const result = await call('list-open-invoices', { customer: '1000', limit: 10 });

		expect(result.isError, text(result)).toBeUndefined();
		expect(result.structuredContent).toMatchObject({
			totalRows: 3,
			items: [{ invoiceNumber: '2026-0042', amount: '181.50', relation: '1000', debitCredit: 'credit' }, {}, {}],
		});
		expect(requests[0]).toContain('<type>IVT</type>');
		expect(requests[0]).toMatch(/<string>dim2<\/string>\s*<string>1000<\/string>/);
	});

	it('reads reversals, spreads and deleted transactions', async () => {
		const { call, requests } = await respond(false, reversalGet, spreadGet, deleted);
		const reversal = await call('get-reversal', { dayBook: 'MEMO', number: 202600003 });
		const spread = await call('get-spread', { dayBook: 'INK', number: 202600001 });
		const list = await call('list-deleted-transactions', {});

		expect(reversal.structuredContent).toEqual({
			original: { dayBook: 'MEMO', number: 202600003 },
			reversed: null,
			reverseInNextPeriod: false,
		});
		expect(spread.structuredContent).toMatchObject({
			original: { dayBook: 'INK', number: 202600001 },
			settings: { intermediateAccount: '2500', startPeriod: { year: 2026, number: 1 } },
		});
		expect((list.structuredContent as { transactions: unknown[] }).transactions[0]).toEqual({
			dayBook: 'HGSF',
			number: 965764205,
			transactionDate: '2024-07-27',
			deletionDate: '2024-08-02T11:55:10.883',
			user: 'AVTZ',
			reason: 'Riqk',
		});
		expect(processXmlRequest(requests[0])).toContain('<reverse action="getreversetransactioninfo">');
		expect(requests[2]).toContain('GetDeletedTransactions');
	});
});

describe('transaction write tools', () => {
	it('books final only when asked, with the extra line fields', async () => {
		const { call, requests } = await respond(true, bankSave, bankSave);
		const bank = {
			dayBook: 'BNK',
			account: '1010',
			date: '2026-11-03',
			lines: [
				{
					debitCredit: 'credit',
					dim1: '1300',
					dim2: '1000',
					value: '121.00',
					dueDate: '2026-12-03',
					freeChar: 'X',
					matches: [
						{ matchDate: '2026-11-03', lines: [{ dayBook: 'VRK', number: 202600012, line: 1, matchValue: '121.00' }] },
					],
				},
			],
		};

		expect((await call('create-bank-transaction', bank)).isError).toBeUndefined();
		await call('create-bank-transaction', { ...bank, final: true, freeText1: 'Statement 12' });

		const provisional = processXmlRequest(requests[0]);
		const final = processXmlRequest(requests[1]);

		expect(provisional).toContain('destiny="temporary"');
		expect(provisional).toContain('<duedate>20261203</duedate>');
		expect(provisional).toContain('<freechar>X</freechar>');
		expect(provisional).toContain(
			'<matches><set><matchdate>20261103</matchdate><lines><line><code>VRK</code><number>202600012</number><line>1</line>',
		);
		expect(final).toContain('destiny="final"');
		expect(final).toContain('<freetext1>Statement 12</freetext1>');
	});

	it('sends the accounts and the total line fields of an invoice', async () => {
		const { call, requests } = await respond(true, salesSave);
		const result = await call('create-sales-transaction', {
			dayBook: 'VRK',
			customer: '1000',
			receivablesAccount: '1300',
			invoiceNumber: '2026-0044',
			date: '2026-11-09',
			comment: 'Returned',
			freeChar: 'N',
			lines: [{ dim1: '8000', value: '100.00', vatCode: 'VH', rate: '0.9215' }],
			vatLines: [{ debitCredit: 'credit', vatCode: 'VH', value: '21.00' }],
		});
		const request = processXmlRequest(requests[0]);

		expect(result.isError, text(result)).toBeUndefined();
		expect(request).toContain('<line type="total" id="1"><dim1>1300</dim1><dim2>1000</dim2>');
		expect(request).toContain('<freechar>N</freechar><comment>Returned</comment>');
		expect(request).toContain('<rate>0.9215</rate>');
		expect(request).toContain('<line type="vat" id="3">');
	});

	it('updates a transaction: reads it, then saves it with the changes', async () => {
		const { call, requests } = await respond(true, salesCreditNote, salesSave);
		const result = await call('update-transaction', {
			kind: 'sales',
			dayBook: 'VRK',
			number: 202600013,
			paymentReference: 'NEW-REF',
		});
		const request = processXmlRequest(requests[1]);

		expect(result.isError, text(result)).toBeUndefined();
		expect(request).toContain('<number>202600013</number>');
		expect(request).toContain('<paymentreference>NEW-REF</paymentreference>');
		expect(request).toContain('destiny="temporary"');
	});

	it('lets Twinfield calculate the VAT lines again when the lines change', async () => {
		const { call, requests } = await respond(true, salesCreditNote, salesSave, salesCreditNote, salesSave);
		const sales = { kind: 'sales', dayBook: 'VRK', number: 202600013 };

		await call('update-transaction', {
			...sales,
			lines: [{ dim1: '8000', value: '50.00', vatCode: 'VH', vatValue: '10.50' }],
		});
		await call('update-transaction', { ...sales, paymentReference: 'NEW-REF' });

		expect(processXmlRequest(requests[1])).not.toContain('type="vat"');
		expect(processXmlRequest(requests[1])).toContain('<vatvalue>10.50</vatvalue>');
		expect(processXmlRequest(requests[3])).toContain('type="vat"');
	});

	it('has write tools that can post final annotated as irreversible', async () => {
		const { client } = await respond(true);
		const tools = (await client.listTools()).tools;

		for (const name of ['create-sales-transaction', 'create-bank-transaction', 'update-transaction']) {
			expect(tools.find((tool) => tool.name === name)?.annotations, name).toMatchObject({ destructiveHint: true });
		}
	});

	it('refuses update fields of another kind before anything is sent', async () => {
		const { call, requests } = await respond(true);
		const memo = { kind: 'journal', dayBook: 'MEMO', number: 202600003 };
		const results = [
			await call('update-transaction', { ...memo, customer: '1000' }),
			await call('update-transaction', { ...memo, lines: [{ dim1: '4008', value: '10.00' }] }),
			await call('update-transaction', { kind: 'bank', dayBook: 'BNK', number: 1, regime: 'Fiscal' }),
		];

		expect(results.map((result) => result.isError)).toEqual([true, true, true]);
		expect(text(results[0] ?? { content: [] })).toContain('`customer` is not a field of a journal transaction.');
		expect(requests).toHaveLength(0);
	});

	it('posts, deletes and changes the pay status', async () => {
		const { call, requests } = await respond(
			true,
			journalPost,
			salesDelete,
			salesChangePayStatus,
			purchaseChangePayStatus,
		);

		await call('post-transaction', { kind: 'journal', dayBook: 'MEMO', number: 202600014 });
		await call('delete-transaction', { kind: 'sales', dayBook: 'VRK', number: 202600014, reason: 'Booked twice' });
		await call('set-transaction-pay-status', { kind: 'sales', dayBook: 'VRK', number: 202600012, include: false });
		await call('set-transaction-pay-status', { kind: 'purchase', dayBook: 'INK', number: 202600021, include: true });

		expect(processXmlRequest(requests[0])).toContain('<transaction action="post">');
		expect(processXmlRequest(requests[1])).toContain('<transaction action="delete" reason="Booked twice">');
		expect(processXmlRequest(requests[2])).toContain('<paystatus>N</paystatus>');
		expect(processXmlRequest(requests[3])).not.toContain('<paystatus>');
	});

	it('requires a reason to delete', async () => {
		const { call, requests } = await respond(true);

		await expect(call('delete-transaction', { kind: 'sales', dayBook: 'VRK', number: 1 })).resolves.toMatchObject({
			isError: true,
		});
		expect(requests).toHaveLength(0);
	});

	it('reverses and spreads', async () => {
		const { call, requests } = await respond(
			true,
			reversalPostFinal,
			reversalPostProvisional,
			reversalUndo,
			spreadPostFinalByLines,
			spreadPostProvisional,
			spreadUndo,
		);
		const memo = { dayBook: 'MEMO', number: 202600003 };
		const purchase = { dayBook: 'INK', number: 202600001, intermediateAccount: '2500' };
		const reversed = await call('reverse-final-transaction', memo);

		expect(reversed.structuredContent).toMatchObject({ dayBook: 'MEMOTEGENBOEKING' });
		expect((await call('set-provisional-reversal', memo)).structuredContent).toMatchObject({
			reverseInNextPeriod: true,
		});
		await call('undo-reversal', memo);
		await call('spread-final-transaction', {
			...purchase,
			lines: [
				{ lineId: 2, startPeriod: '2026/01', endPeriod: '2026/02' },
				{ lineId: 4, startPeriod: '2026/03', endPeriod: '2026/05' },
			],
		});
		await call('spread-provisional-transaction', { ...purchase, startPeriod: '2026/01', endPeriod: '2026/02' });
		await call('undo-spread', { dayBook: 'INK', number: 202600001 });

		expect(requests.map((request) => /action="(\w+)"/.exec(processXmlRequest(request))?.[1])).toEqual([
			'postfinal',
			'postprovisional',
			'undo',
			'postfinalbylines',
			'postprovisional',
			'undo',
		]);
	});

	it('refuses spread settings with periods and lines', async () => {
		const { call, requests } = await respond(true);
		const result = await call('spread-provisional-transaction', {
			dayBook: 'INK',
			number: 1,
			intermediateAccount: '2500',
			startPeriod: '2026/01',
			endPeriod: '2026/02',
			lines: [{ lineId: 2, startPeriod: '2026/01', endPeriod: '2026/02' }],
		});

		expect(result.isError).toBe(true);
		expect(requests).toHaveLength(0);
	});

	it('registers and unregisters a blocked value', async () => {
		const { call, requests } = await respond(true, blockedValue, blockedValue);
		const line = { dayBook: 'INK', number: 202600021, line: 1 };

		expect((await call('register-blocked-value', { ...line, value: '2000.00' })).isError).toBeUndefined();
		expect((await call('unregister-blocked-value', line)).isError).toBeUndefined();
		expect(requests[0]).toContain('RegisterBlockedAmountForTransaction');
		expect(requests[0]).toContain('2000.00');
		expect(requests[1]).toContain('UnregisterBlockedAmountForTransaction');
	});
});
