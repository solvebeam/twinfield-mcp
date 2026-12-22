import { type CallToolResult, Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { StaticAccessTokenProvider, Twinfield } from '@solvebeam/twinfield';
import culturesJson from '@solvebeam/twinfield-fixtures/rest/sales-articles-cultures.json?raw';
import salesArticleJson from '@solvebeam/twinfield-fixtures/rest/sales-articles-get.json?raw';
import salesArticleList from '@solvebeam/twinfield-fixtures/rest/sales-articles-list.json?raw';
import articleActivate from '@solvebeam/twinfield-fixtures/soap/article-activate.xml?raw';
import articleDelete from '@solvebeam/twinfield-fixtures/soap/article-delete.xml?raw';
import articleRead from '@solvebeam/twinfield-fixtures/soap/article-read.xml?raw';
import articleNotFound from '@solvebeam/twinfield-fixtures/soap/article-read-not-found.xml?raw';
import articleSave from '@solvebeam/twinfield-fixtures/soap/article-save.xml?raw';
import finderArticles from '@solvebeam/twinfield-fixtures/soap/finder-articles.xml?raw';
import finderInvoiceTypes from '@solvebeam/twinfield-fixtures/soap/finder-invoice-types.xml?raw';
import officesPage1 from '@solvebeam/twinfield-fixtures/soap/finder-offices-with-id-page-1.xml?raw';
import officesPage2 from '@solvebeam/twinfield-fixtures/soap/finder-offices-with-id-page-2.xml?raw';
import finderSubArticles from '@solvebeam/twinfield-fixtures/soap/finder-sub-articles.xml?raw';
import invoiceCalculate from '@solvebeam/twinfield-fixtures/soap/sales-invoice-calculate.xml?raw';
import invoiceReadConcept from '@solvebeam/twinfield-fixtures/soap/sales-invoice-read-concept.xml?raw';
import invoiceReadFinal from '@solvebeam/twinfield-fixtures/soap/sales-invoice-read-final.xml?raw';
import invoiceSave from '@solvebeam/twinfield-fixtures/soap/sales-invoice-save.xml?raw';
import invoiceSaveFinal from '@solvebeam/twinfield-fixtures/soap/sales-invoice-save-final.xml?raw';
import salesTransactionRead from '@solvebeam/twinfield-fixtures/soap/sales-transaction-read.xml?raw';
import { describe, expect, it } from 'vitest';
import { createTwinfieldMcpServer } from '../src/index.js';
import { connect, organisation, processXmlRequest, text, xmlResponse } from './helpers.js';

const COMPANY_ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const ARTICLE_ID = 'c8399ffa-1ace-d26b-0e98-d06f96dc3691';
const VAT_CODE_ID = '439518ff-cec0-3268-535d-dc208afe8f62';
const BASE = `https://example.twinfield.com/Api/organisations/${organisation.id}/companies/${COMPANY_ID}/sales`;

const soap = (write: boolean, ...responses: string[]) =>
	connect({ write, defaultOffice: '1000', responses: responses.map((xml) => xmlResponse(xml)) });

function json(body: string, init: ResponseInit = {}): Response {
	return new Response(body, { status: 200, ...init, headers: { 'Content-Type': 'application/json', ...init.headers } });
}

interface RecordedRequest {
	method: string;
	url: string;
	body: string;
	headers: Headers;
}

/**
 * Like `connect()`, but records method, URL and headers too, for the REST API. The company ID is looked up first
 * with the offices Finder, so those two responses come first.
 */
async function connectRest(write: boolean, ...responses: Response[]) {
	const queue = [xmlResponse(officesPage1), xmlResponse(officesPage2), ...responses];
	const requests: RecordedRequest[] = [];
	const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
		const request = new Request(input, init);
		requests.push({ method: request.method, url: request.url, body: await request.text(), headers: request.headers });
		const response = queue.shift();

		if (response === undefined) {
			throw new Error(`Unexpected request: ${request.method} ${request.url}`);
		}

		return response;
	};
	const tokens = new StaticAccessTokenProvider({
		accessToken: 'token-123',
		expiresAt: Date.now() + 3_600_000,
		clusterUrl: 'https://example.twinfield.com/',
		userCode: 'JDOE',
		organisation,
	});
	const server = createTwinfieldMcpServer({
		twinfield: new Twinfield({ tokens, fetch }),
		defaultOffice: '1000',
		write,
	});
	const client = new Client({ name: 'test', version: '1.0.0' });
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

	await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

	const call = async (name: string, args: Record<string, unknown> = {}): Promise<CallToolResult> =>
		(await client.callTool({ name, arguments: args })) as CallToolResult;
	/** The requests after the company ID lookup. */
	const rest = (): RecordedRequest[] => requests.filter(({ url }) => url.includes('/Api/'));

	return { call, rest };
}

const readTools = [
	'calculate-sales-invoice',
	'export-sales-articles',
	'get-article',
	'get-sales-article',
	'get-sales-invoice',
	'get-sales-invoice-transaction',
	'list-invoice-types',
	'list-sales-article-cultures',
	'list-sub-articles',
	'search-articles',
	'search-sales-articles',
];

const writeTools = [
	'activate-article',
	'create-article',
	'create-sales-article',
	'create-sales-invoice',
	'delete-article',
	'delete-sales-article',
	'finalize-sales-invoice',
	'import-sales-articles',
	'update-article',
	'update-sales-article',
	'update-sales-invoice',
];

const oneOffLine = { article: '0', description: 'Delivery', unitPriceExcl: '25.00', vatCode: 'VH', dim1: '8020' };

describe('invoicing toolset', () => {
	it('has the read tools without write, and the write tools only with write', async () => {
		const readOnlyNames = (await (await connect({ defaultOffice: '1000' })).client.listTools()).tools.map(
			({ name }) => name,
		);
		const all = (await (await connect({ write: true, defaultOffice: '1000' })).client.listTools()).tools;

		for (const name of readTools) {
			expect(readOnlyNames, name).toContain(name);
		}

		for (const name of writeTools) {
			expect(readOnlyNames, name).not.toContain(name);
			expect(
				all.map((tool) => tool.name),
				name,
			).toContain(name);
		}

		for (const tool of all.filter(({ name }) => writeTools.includes(name))) {
			expect(tool.annotations?.readOnlyHint, tool.name).toBe(false);
			expect(tool.description, tool.name).toContain('wait until they agree');
		}

		for (const name of ['create-sales-invoice', 'finalize-sales-invoice', 'delete-article', 'delete-sales-article']) {
			const tool = all.find((item) => item.name === name);

			expect(tool?.annotations?.destructiveHint, name).toBe(true);
			expect(tool?.annotations?.idempotentHint, name).toBe(false);
			expect(tool?.description, name).toContain('every time');
		}

		expect(all.find(({ name }) => name === 'import-sales-articles')?.annotations?.idempotentHint).toBe(false);
	});
});

describe('sales invoices', () => {
	it('reads an invoice as structured content without the company', async () => {
		const { call, requests } = await soap(false, invoiceReadConcept);
		const result = await call('get-sales-invoice', { invoiceType: 'FACTUUR', invoiceNumber: 12 });

		expect(result.isError, text(result)).toBeUndefined();
		expect(result.structuredContent).toMatchObject({ invoiceType: 'FACTUUR', invoiceNumber: 12, status: 'concept' });
		expect(result.structuredContent).not.toHaveProperty('company');
		expect(processXmlRequest(requests[0])).toContain('<invoicenumber>12</invoicenumber>');
	});

	it('lists invoice types', async () => {
		const { call } = await soap(false, finderInvoiceTypes);
		const result = await call('list-invoice-types', {});

		expect(result.isError, text(result)).toBeUndefined();
		expect(result.structuredContent).toMatchObject({ items: [{ code: 'FACTUUR' }, { code: 'UREN' }] });
	});

	it('calculates without saving, also without write', async () => {
		const { call, requests } = await soap(false, invoiceCalculate);
		const result = await call('calculate-sales-invoice', {
			invoiceType: 'FACTUUR',
			customer: '1000',
			lines: [oneOffLine],
		});

		expect(result.isError, text(result)).toBeUndefined();
		expect(result.structuredContent).toHaveProperty('totals');
		expect(processXmlRequest(requests[0])).toContain('<salesinvoice calculateonly="true">');
	});

	it('reads the booked sales transaction of a final invoice', async () => {
		const { call, requests } = await soap(false, invoiceReadFinal, salesTransactionRead);
		const result = await call('get-sales-invoice-transaction', { invoiceType: 'FACTUUR', invoiceNumber: 5 });

		expect(result.isError, text(result)).toBeUndefined();
		expect(requests).toHaveLength(2);
		expect(processXmlRequest(requests[1])).toContain('<type>transaction</type>');
	});

	it('creates a final invoice only when asked, with all header and line fields', async () => {
		const { call, requests } = await soap(true, invoiceSave, invoiceSaveFinal);
		const concept = await call('create-sales-invoice', {
			invoiceType: 'FACTUUR',
			customer: '1000',
			lines: [oneOffLine],
		});

		expect(concept.isError, text(concept)).toBeUndefined();
		expect(processXmlRequest(requests[0])).toContain('<status>concept</status>');

		const result = await call('create-sales-invoice', {
			invoiceType: 'FACTUUR',
			customer: '1000',
			status: 'final',
			bank: 'BNK',
			paymentMethod: 'documentsAgainstAcceptance',
			invoiceAddressNumber: 1,
			deliveryAddressNumber: 2,
			lines: [{ article: 'BIKE', subArticle: 'BIKE.L', units: 2, freeText1: 'Order 42', allowDiscountOrPremium: true }],
		});
		const request = processXmlRequest(requests[1]);

		expect(result.isError, text(result)).toBeUndefined();
		expect(request).toContain('<status>final</status>');
		expect(request).toContain('<bank>BNK</bank>');
		expect(request).toContain('<paymentmethod>da</paymentmethod>');
		expect(request).toContain('<invoiceaddressnumber>1</invoiceaddressnumber>');
		expect(request).toContain('<deliveraddressnumber>2</deliveraddressnumber>');
		expect(request).toContain('<units>2</units>');
		expect(request).toContain('<allowdiscountorpremium>true</allowdiscountorpremium>');
		expect(request).toContain('<freetext1>Order 42</freetext1>');
	});

	it('updates a concept invoice and keeps its lines', async () => {
		const { call, requests } = await soap(true, invoiceReadConcept, invoiceSave);
		const result = await call('update-sales-invoice', {
			invoiceType: 'FACTUUR',
			invoiceNumber: 12,
			footerText: 'Thank you!',
		});
		const request = processXmlRequest(requests[1]);

		expect(result.isError, text(result)).toBeUndefined();
		expect(request).toContain('<invoicenumber>12</invoicenumber>');
		expect(request).toContain('<footertext>Thank you!</footertext>');
		expect(request).toContain('<status>concept</status>');
		expect(request).toContain('<line id="1">');
	});

	it('finalizes a concept invoice, and only ignores warnings when asked', async () => {
		const { call, requests } = await soap(
			true,
			invoiceReadConcept,
			invoiceSaveFinal,
			invoiceReadConcept,
			invoiceSaveFinal,
		);
		const result = await call('finalize-sales-invoice', { invoiceType: 'FACTUUR', invoiceNumber: 12 });
		const ignored = await call('finalize-sales-invoice', {
			invoiceType: 'FACTUUR',
			invoiceNumber: 12,
			ignoreWarnings: true,
		});

		expect(result.isError, text(result)).toBeUndefined();
		expect(processXmlRequest(requests[1])).toContain('<status>final</status>');
		expect(processXmlRequest(requests[1])).not.toContain('raisewarning');
		expect(ignored.isError, text(ignored)).toBeUndefined();
		expect(processXmlRequest(requests[3])).toContain('<salesinvoice raisewarning="false">');
		expect(processXmlRequest(requests[3])).toContain('<period raisewarning="false">');
		expect(processXmlRequest(requests[3])).toContain('<status>final</status>');
		expect(processXmlRequest(requests[3])).toContain('<invoicenumber>12</invoicenumber>');
	});
});

describe('articles', () => {
	it('searches, lists sub-articles and reads an article', async () => {
		const { call, requests } = await soap(false, finderArticles, finderSubArticles, articleRead);

		const search = await call('search-articles', { pattern: 'BIKE*', field: 'code', vat: 'exclusive', limit: 10 });
		const subArticles = await call('list-sub-articles', { article: 'BIKE' });
		const article = await call('get-article', { code: 'BIKE' });

		expect(search.isError, text(search)).toBeUndefined();
		expect(requests[0]).toContain('BIKE*');
		expect(requests[0]).toContain('vat');
		expect(subArticles.structuredContent).toMatchObject({
			items: [{ articleCode: 'BIKE', code: 'BIKE.L' }, { code: 'BIKE.M' }],
		});
		expect(article.structuredContent).toMatchObject({ code: 'BIKE', status: 'active' });
		expect(article.structuredContent).not.toHaveProperty('company');
	});

	it('creates an article after checking the code is free', async () => {
		const { call, requests } = await soap(true, articleNotFound, articleSave, articleRead);
		const result = await call('create-article', {
			code: 'BIKE',
			name: 'Bike summer edition',
			vatCode: 'VH',
			subArticles: [{ code: 'BIKE.L', name: "Lady's bike", generalLedgerAccount: '8050', unitPriceExcl: '750.00' }],
		});

		expect(result.isError, text(result)).toBeUndefined();
		expect(processXmlRequest(requests[1])).toContain('<subcode>BIKE.L</subcode>');
	});

	it('updates, deletes and activates an article', async () => {
		const { call, requests } = await soap(
			true,
			articleRead,
			articleSave,
			articleRead,
			articleRead,
			articleDelete,
			articleRead,
			articleActivate,
		);

		const updated = await call('update-article', { code: 'BIKE', name: 'Bike winter edition' });
		const deleted = await call('delete-article', { code: 'BIKE' });
		const activated = await call('activate-article', { code: 'BIKE' });

		expect(updated.isError, text(updated)).toBeUndefined();
		expect(processXmlRequest(requests[1])).toContain('<name>Bike winter edition</name>');
		expect(deleted.structuredContent).toEqual({ code: 'BIKE', status: 'deleted' });
		expect(processXmlRequest(requests[4])).toContain('<header status="deleted">');
		expect(activated.isError, text(activated)).toBeUndefined();
		expect(processXmlRequest(requests[6])).toContain('<header status="active">');
	});
});

describe('update-article', () => {
	it('keeps the stored values of a sub-article it changes', async () => {
		const { call, requests } = await soap(true, articleRead, articleRead, articleSave, articleRead);
		const result = await call('update-article', {
			code: 'BIKE',
			subArticles: [{ code: 'BIKE.M', unitPriceExcl: '799.00' }],
		});
		const request = processXmlRequest(requests[2]);

		expect(result.isError, text(result)).toBeUndefined();
		expect(request).toContain('<line><unitspriceexcl>799.00</unitspriceexcl><unitspriceinc/><units>1</units>');
		expect(request).toContain(
			'<subcode>BIKE.M</subcode><freetext1>8051</freetext1><freetext2>00001</freetext2><freetext3>Summer</freetext3>',
		);
		expect(request).toContain('<shortname>Lady summer</shortname><subcode>BIKE.L</subcode>');
	});

	it('needs a name and revenue account for a new sub-article', async () => {
		const { call, requests } = await soap(true, articleRead);
		const result = await call('update-article', {
			code: 'BIKE',
			subArticles: [{ code: 'BIKE.X', unitPriceExcl: '1.00' }],
		});

		expect(result.isError).toBe(true);
		expect(text(result)).toContain('give the name and generalLedgerAccount');
		expect(requests).toHaveLength(1);
	});
});

describe('sales articles', () => {
	it('searches with filters, reads, and lists cultures', async () => {
		const { call, rest } = await connectRest(false, json(salesArticleList), json(salesArticleJson), json(culturesJson));

		const search = await call('search-sales-articles', {
			pattern: 'Bike*',
			culture: 'nl-NL',
			vatCodeIds: [VAT_CODE_ID],
			grossPriceFrom: '10',
			orderBy: 'name',
			limit: 10,
		});
		const article = await call('get-sales-article', { id: ARTICLE_ID });
		const cultures = await call('list-sales-article-cultures');

		expect(search.isError, text(search)).toBeUndefined();
		expect(rest()[0]?.url).toBe(
			`${BASE}/articles?searchPattern=Bike*&limit=10&offset=0&customerCultureCode=nl-NL&vats=${VAT_CODE_ID}&grossPriceFrom=10.0000&orderBy=name&asc=true`,
		);
		expect(search.structuredContent).toMatchObject({ total: 8 });
		expect(article.structuredContent).toMatchObject({ id: ARTICLE_ID, version: 2 });
		expect(article.structuredContent).not.toHaveProperty('company');
		expect((cultures.structuredContent as { items: unknown[] }).items[0]).toMatchObject({ code: 'en-GB' });
	});

	it('exports and imports CSV', async () => {
		const csv =
			'Name,Code,NetPrice,GrossPrice,VatCode,RevenueTypeCode,CostCenterCode,ArticleId\r\nBike,BIKE,825.00,,VH,8000,,\r\n';
		const { call, rest } = await connectRest(
			true,
			new Response(csv, {
				headers: { 'Content-Type': 'text/csv', 'Content-Disposition': 'attachment; filename=articles.csv' },
			}),
			json('[{"row":1}]'),
		);

		const exported = await call('export-sales-articles', {});
		const imported = await call('import-sales-articles', { contents: csv });

		expect(exported.structuredContent).toEqual({ fileName: 'articles.csv', contentType: 'text/csv', text: csv });
		expect(rest()[1]?.url).toBe(`${BASE}/articles/import`);
		expect(rest()[1]?.body).toContain(csv);
		expect(imported.structuredContent).toEqual({ rows: [{ row: 1 }] });
	});

	it('creates, updates and deletes', async () => {
		const { call, rest } = await connectRest(
			true,
			json(salesArticleJson, { status: 201 }),
			json(salesArticleJson),
			json(salesArticleJson),
			new Response(null, { status: 204 }),
		);

		const created = await call('create-sales-article', {
			name: 'Bike',
			vatCodeId: VAT_CODE_ID,
			code: 'BIKE',
			netPrice: '825',
		});
		const updated = await call('update-sales-article', { id: ARTICLE_ID, grossPrice: '999' });
		const deleted = await call('delete-sales-article', { id: ARTICLE_ID, version: 2 });
		const [post, , put, del] = rest();

		expect(created.isError, text(created)).toBeUndefined();
		expect(post?.method).toBe('POST');
		expect(post?.body).toBe(
			`{"name":"Bike","code":"BIKE","vatId":"${VAT_CODE_ID}","translations":{},"netPrice":825.0000}`,
		);
		expect(updated.isError, text(updated)).toBeUndefined();
		expect(put?.method).toBe('PUT');
		expect(put?.headers.get('If-Match')).toBe('2');
		expect(put?.body).toContain('"grossPrice":999.0000');
		expect(deleted.structuredContent).toEqual({ id: ARTICLE_ID, deleted: true });
		expect(del?.method).toBe('DELETE');
		expect(del?.headers.get('If-Match')).toBe('2');
	});

	it('merges the translations it is given with the stored ones', async () => {
		const stored = salesArticleJson.replace(
			'"translations": {}',
			'"translations": {"nl-NL": "Fiets", "de-DE": "Fahrrad"}',
		);
		const { call, rest } = await connectRest(true, json(stored), json(stored));
		const result = await call('update-sales-article', {
			id: ARTICLE_ID,
			translations: { 'en-GB': 'Bike', 'de-DE': null },
		});

		expect(result.isError, text(result)).toBeUndefined();
		expect(rest()[1]?.body).toContain('"translations":{"nl-NL":"Fiets","en-GB":"Bike"}');
		expect(rest()[1]?.body).toContain('"netPrice":12.0000');
	});
});
