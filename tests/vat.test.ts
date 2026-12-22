import vatCodesGet from '@solvebeam/twinfield-fixtures/rest/vat-codes-get.json?raw';
import declarationsCount from '@solvebeam/twinfield-fixtures/soap/declarations-count.xml?raw';
import declarationsList from '@solvebeam/twinfield-fixtures/soap/declarations-list.xml?raw';
import setToSent from '@solvebeam/twinfield-fixtures/soap/declarations-set-to-sent.xml?raw';
import paymentReference from '@solvebeam/twinfield-fixtures/soap/declarations-vat-return-payment-reference.xml?raw';
import vatReturnXbrl from '@solvebeam/twinfield-fixtures/soap/declarations-vat-return-xbrl.xml?raw';
import finderOffices from '@solvebeam/twinfield-fixtures/soap/finder-offices-with-id-page-1.xml?raw';
import finderVatCodes from '@solvebeam/twinfield-fixtures/soap/finder-vat-codes.xml?raw';
import vatActivate from '@solvebeam/twinfield-fixtures/soap/vat-activate.xml?raw';
import vatDelete from '@solvebeam/twinfield-fixtures/soap/vat-delete.xml?raw';
import vatRead from '@solvebeam/twinfield-fixtures/soap/vat-read.xml?raw';
import vatReadNotFound from '@solvebeam/twinfield-fixtures/soap/vat-read-not-found.xml?raw';
import vatSave from '@solvebeam/twinfield-fixtures/soap/vat-save.xml?raw';
import { describe, expect, it } from 'vitest';
import { connect, processXmlRequest, text, xmlResponse } from './helpers.js';

const writeTools = [
	'activate-vat-code',
	'add-vat-percentage',
	'create-vat-code',
	'delete-vat-code',
	'set-vat-return-status',
	'update-vat-code',
];

const readTools = [
	'count-vat-returns',
	'get-vat-code',
	'get-vat-code-details',
	'get-vat-return',
	'get-vat-return-payment-reference',
	'list-vat-returns',
	'search-vat-code-details',
	'search-vat-codes',
];

function json(body: string): Response {
	return new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } });
}

/** The Finder offices with their GUIDs, which the REST calls look up first. */
function offices(): Response {
	return xmlResponse(finderOffices.replace('<TotalRows>3</TotalRows>', '<TotalRows>2</TotalRows>'));
}

describe('vat tools', () => {
	it('has only the read tools without write', async () => {
		const { client } = await connect({ defaultOffice: '1000', toolsets: ['vat'] });
		const names = (await client.listTools()).tools.map(({ name }) => name);

		for (const name of readTools) {
			expect(names, name).toContain(name);
		}

		for (const name of writeTools) {
			expect(names, name).not.toContain(name);
		}
	});

	it('marks the write tools', async () => {
		const { client } = await connect({ write: true, defaultOffice: '1000', toolsets: ['vat'] });
		const tools = (await client.listTools()).tools.filter(({ name }) => writeTools.includes(name));

		expect(tools.map(({ name }) => name).sort()).toEqual(writeTools);

		for (const { name, annotations, description } of tools) {
			expect(annotations?.readOnlyHint, name).toBe(false);
			expect(description, name).toContain('wait until they agree');
		}

		for (const name of ['delete-vat-code', 'set-vat-return-status']) {
			const tool = tools.find((item) => item.name === name);

			expect(tool?.annotations?.destructiveHint, name).toBe(true);
			expect(tool?.description, name).toContain('cannot be undone');
		}
	});

	it('searches and reads VAT codes', async () => {
		const { call, requests } = await connect({
			defaultOffice: '1000',
			responses: [xmlResponse(finderVatCodes), xmlResponse(vatRead)],
		});

		const search = await call('search-vat-codes', { pattern: 'V*', vatType: 'sales' });
		const vatCode = await call('get-vat-code', { code: 'VH' });

		expect(search.isError, text(search)).toBeUndefined();
		expect(search.structuredContent).toMatchObject({ items: expect.any(Array) });
		expect(JSON.stringify(search.structuredContent)).not.toContain('organisation');
		expect(requests[0]).toContain('<type>VAT</type>');
		expect(requests[0]).toContain('<pattern>V*</pattern>');
		expect(requests[0]).toContain('vattype');
		expect(vatCode.structuredContent).toMatchObject({ code: 'VH', type: 'sales', percentages: expect.any(Array) });
		expect(vatCode.structuredContent).not.toHaveProperty('company');
		expect(processXmlRequest(requests[1])).toContain('<type>vat</type><code>VH</code>');
	});

	it('reads a VAT code of the REST API', async () => {
		const { call } = await connect({ defaultOffice: '1000', responses: [offices(), json(vatCodesGet)] });
		const result = await call('get-vat-code-details', { id: 'b88886c7-de77-51c8-021c-d60e2ff53953' });

		expect(result.isError, text(result)).toBeUndefined();
		expect(result.structuredContent).toMatchObject({ code: 'KST_QST', type: 'sales' });
	});

	it('lists, counts and downloads VAT returns', async () => {
		const { call, requests } = await connect({
			defaultOffice: '1000',
			responses: [
				xmlResponse(declarationsList),
				xmlResponse(declarationsCount),
				xmlResponse(vatReturnXbrl),
				xmlResponse(paymentReference),
			],
		});

		const list = await call('list-vat-returns', { year: 2025 });
		const count = await call('count-vat-returns');
		const xbrl = await call('get-vat-return', { id: 2909, kind: 'vat' });
		const reference = await call('get-vat-return-payment-reference', { id: 2909 });

		expect((list.structuredContent as { returns: unknown[] }).returns[0]).toMatchObject({
			id: 6679,
			type: 'VATTURNOVER',
			office: '6443',
		});
		expect(requests[0]).toContain('<GetRangeOfSummariesByDeclarationYear>');
		expect(requests[0]).toContain('<declarationYear>2025</declarationYear>');
		expect(count.structuredContent).toEqual({ count: 9 });
		expect(text(xbrl).startsWith('<?xml')).toBe(true);
		expect(text(xbrl)).toContain('xbrli:xbrl');
		expect(requests[2]).toContain('<GetVatReturnAsXbrl><documentId>2909</documentId>');
		expect(reference.structuredContent).toEqual({ id: 2909, paymentReference: '9096427548239821+' });
	});

	it('creates a VAT code after checking it does not exist', async () => {
		const { call, requests } = await connect({
			write: true,
			defaultOffice: '1000',
			responses: [xmlResponse(vatReadNotFound), xmlResponse(vatSave), xmlResponse(vatRead)],
		});

		const result = await call('create-vat-code', {
			code: 'VH',
			name: 'BTW Hoog',
			type: 'sales',
			percentages: [
				{
					from: '2012-10-01',
					percentage: '21',
					accounts: [{ generalLedgerAccount: '16615', vatGroup: { country: 'NL', group: 'NL1A' } }],
				},
			],
		});

		expect(result.isError, text(result)).toBeUndefined();
		expect(processXmlRequest(requests[1])).toContain(
			'<percentage><date>20121001</date><percentage>21</percentage><name>BTW Hoog</name>',
		);
		expect(processXmlRequest(requests[1])).toContain(
			'<dim1>16615</dim1><groupcountry>NL</groupcountry><group>NL1A</group>',
		);
	});

	it('adds a percentage with the accounts of the one before', async () => {
		const { call, requests } = await connect({
			write: true,
			defaultOffice: '1000',
			responses: [xmlResponse(vatRead), xmlResponse(vatSave), xmlResponse(vatRead)],
		});

		const result = await call('add-vat-percentage', { code: 'VH', from: '2027-01-01', percentage: '22' });
		const request = processXmlRequest(requests[1]);

		expect(result.isError, text(result)).toBeUndefined();
		expect(request).toContain('<date>20270101</date><percentage>22</percentage><name>BTW 21%</name>');
		expect(request.match(/<dim1>16615<\/dim1>/g)).toHaveLength(3);
	});

	it('deletes and activates a VAT code, and sets the status of a return', async () => {
		const { call, requests } = await connect({
			write: true,
			defaultOffice: '1000',
			responses: [xmlResponse(vatDelete), xmlResponse(vatActivate), xmlResponse(setToSent)],
		});

		const deleted = await call('delete-vat-code', { code: 'VH' });
		const activated = await call('activate-vat-code', { code: 'VH' });
		const sent = await call('set-vat-return-status', { id: 2909, status: 'sent' });
		const rejected = await call('set-vat-return-status', { id: 2909, status: 'rejected' });

		expect(deleted.structuredContent).toEqual({ code: 'VH', result: 'deleted' });
		expect(processXmlRequest(requests[0])).toContain('<vat status="deleted">');
		expect(activated.isError, text(activated)).toBeUndefined();
		expect(processXmlRequest(requests[1])).toContain('<vat status="active">');
		expect(sent.structuredContent).toEqual({ id: 2909, status: 'sent' });
		expect(requests[2]).toContain('<SetToSent><documentId>2909</documentId></SetToSent>');
		expect(rejected.isError).toBe(true);
		expect(requests).toHaveLength(3);
	});
});
