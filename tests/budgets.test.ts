import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { StaticAccessTokenProvider, Twinfield } from '@solvebeam/twinfield';
import budgetsGet from '@solvebeam/twinfield-fixtures/rest/budgets-get.json?raw';
import budgetsLine from '@solvebeam/twinfield-fixtures/rest/budgets-line.json?raw';
import budgetsLines from '@solvebeam/twinfield-fixtures/rest/budgets-lines.json?raw';
import budgetsList from '@solvebeam/twinfield-fixtures/rest/budgets-list.json?raw';
import defaultDistribution from '@solvebeam/twinfield-fixtures/rest/spreading-templates-default-distribution.json?raw';
import budgetTotals from '@solvebeam/twinfield-fixtures/soap/budget-totals.xml?raw';
import finderBudgets from '@solvebeam/twinfield-fixtures/soap/finder-budgets.xml?raw';
import finderOffices from '@solvebeam/twinfield-fixtures/soap/finder-offices-with-id-page-1.xml?raw';
import { describe, expect, it } from 'vitest';
import { createTwinfieldMcpServer } from '../src/index.js';
import { organisation, text, xmlResponse } from './helpers.js';

const COMPANY_ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const BUDGET_ID = '0b729034-5138-6060-bd10-ad455c6d995c';
const ACCOUNT_ID = 'db528b85-21be-2de8-d376-f0a376a626ec';
const BASE = `https://example.twinfield.com/Api/organisations/${organisation.id}/companies/${COMPANY_ID}/budgeting`;

const writeTools = [
	'copy-budget-lines',
	'create-budget',
	'create-budget-line',
	'create-spreading-template',
	'delete-budget',
	'delete-budget-lines',
	'delete-spreading-template',
	'import-budget-lines',
	'spread-budget-amount',
	'update-budget',
	'update-budget-line',
	'update-spreading-template',
];

const readTools = [
	'export-budget',
	'get-budget',
	'get-budget-import-template',
	'get-budget-line',
	'get-budget-totals',
	'get-default-spreading-distribution',
	'get-spreading-template',
	'list-budget-account-lines',
	'list-budget-lines',
	'list-budget-periods',
	'list-budgets',
	'list-spreading-templates',
	'search-budgets',
];

function json(body: string): Response {
	return new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } });
}

function empty(status = 204, headers: Record<string, string> = {}): Response {
	return new Response(null, { status, headers });
}

/** The Finder offices with their GUIDs, which the first REST call looks up. */
function offices(): Response {
	return xmlResponse(finderOffices.replace('<TotalRows>3</TotalRows>', '<TotalRows>2</TotalRows>'));
}

/** Like `connect()` of the helpers, but records the method and URL of every request too. */
async function connect(options: { responses?: Response[]; write?: boolean } = {}) {
	const responses = [...(options.responses ?? [])];
	const requests: { method: string; url: string; body: string }[] = [];
	const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
		const request = new Request(input, init);
		requests.push({ method: request.method, url: request.url, body: await request.text() });
		const response = responses.shift();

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
		write: options.write,
		toolsets: ['budgets'],
	});
	const client = new Client({ name: 'test', version: '1.0.0' });
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

	await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

	const call = async (name: string, args: Record<string, unknown> = {}) =>
		await client.callTool({ name, arguments: args });

	return { client, call, requests };
}

describe('budget tools', () => {
	it('has only the read tools without write', async () => {
		const { client } = await connect();
		const names = (await client.listTools()).tools.map(({ name }) => name);

		for (const name of readTools) {
			expect(names, name).toContain(name);
		}

		for (const name of writeTools) {
			expect(names, name).not.toContain(name);
		}
	});

	it('marks the write tools', async () => {
		const { client } = await connect({ write: true });
		const tools = (await client.listTools()).tools.filter(({ name }) => writeTools.includes(name));

		expect(tools.map(({ name }) => name).sort()).toEqual(writeTools);

		for (const { name, annotations, description } of tools) {
			expect(annotations?.readOnlyHint, name).toBe(false);
			expect(description, name).toContain('wait until they agree');
			expect(annotations?.destructiveHint, name).toBe(!name.startsWith('create-'));

			if (name.startsWith('delete-')) {
				expect(description, name).toContain('cannot be undone');
			}
		}
	});

	it('searches budgets and gives budget versus actual', async () => {
		const { call, requests } = await connect({
			responses: [xmlResponse(finderBudgets), xmlResponse(budgetTotals)],
		});

		const search = await call('search-budgets', { pattern: '0*' });
		const totals = await call('get-budget-totals', {
			code: '001',
			year: 2025,
			by: 'project',
			periodFrom: 1,
			periodTo: 6,
			generalLedgerAccountFrom: '8000',
			generalLedgerAccountTo: '8999',
			dimension2From: 'KPL100',
			transactions: 'final',
		});

		expect(search.isError, text(search as never)).toBeUndefined();
		expect(requests[0]?.body).toContain('<type>BDS</type>');
		expect(requests[0]?.body).toContain('<pattern>0*</pattern>');
		expect(totals.isError, text(totals as never)).toBeUndefined();
		expect(requests[1]?.url).toContain('/webservices/BudgetService.svc');
		expect(requests[1]?.body).toContain(
			'i:type="a:GetBudgetByProject"><a:Code>001</a:Code><a:Dim1From>8000</a:Dim1From><a:Dim1To>8999</a:Dim1To>' +
				'<a:Dim2From>KPL100</a:Dim2From><a:Dim2To>KPL100</a:Dim2To><a:IncludeFinal>true</a:IncludeFinal>' +
				'<a:IncludeProvisional>false</a:IncludeProvisional><a:PeriodFrom>1</a:PeriodFrom><a:PeriodTo>6</a:PeriodTo>',
		);

		const [first] = (totals.structuredContent as { totals: Record<string, unknown>[] }).totals;

		expect(first).toMatchObject({
			period: 1,
			generalLedgerAccount: '8000',
			budget: { total: '-15000.0000' },
			actual: { total: '-12500.0000' },
		});
		expect(first).not.toHaveProperty('company');
	});

	it('lists and reads budgets and lines on the REST API', async () => {
		const { call, requests } = await connect({
			responses: [offices(), json(budgetsList), json(budgetsGet), json(budgetsLines), json(defaultDistribution)],
		});

		const list = await call('list-budgets', { pattern: '2*', orderBy: 'code', descending: true });
		const budget = await call('get-budget', { id: BUDGET_ID });
		const lines = await call('list-budget-lines', { budgetId: BUDGET_ID, year: 2027, type: 'monetary', period: 1 });
		const distribution = await call('get-default-spreading-distribution');

		expect(list.isError, text(list as never)).toBeUndefined();
		expect(requests[1]?.url).toBe(`${BASE}/budgets?searchPattern=2*&limit=50&offset=0&orderBy=code&asc=false`);
		expect(budget.structuredContent).toMatchObject({ id: BUDGET_ID, code: '208', name: 'Pglvum' });
		expect(budget.structuredContent).not.toHaveProperty('company');
		expect(requests[3]?.url).toBe(`${BASE}/budgets/${BUDGET_ID}/lines/2027?limit=50&offset=0&period=1&type=monetary`);
		expect(lines.isError, text(lines as never)).toBeUndefined();
		expect((lines.structuredContent as { items: { period: string }[] }).items[0]?.period).toMatch(/^\d{4}\/\d{2}$/);
		expect(distribution.isError, text(distribution as never)).toBeUndefined();
		expect(requests[4]?.url).toBe(`${BASE}/spreadingtemplates/defaultdistribution`);
	});

	it('creates a budget, adds and spreads lines, and deletes them', async () => {
		const { call, requests } = await connect({
			write: true,
			responses: [
				offices(),
				empty(201, { Location: `${BASE}/budgets/${BUDGET_ID}` }),
				json(budgetsGet),
				empty(201),
				json(budgetsLine),
				empty(),
				empty(),
				empty(),
			],
		});

		const created = await call('create-budget', { code: '208', name: 'Pglvum' });
		const line = await call('create-budget-line', {
			budgetId: BUDGET_ID,
			period: '2027/03',
			generalLedgerAccountId: ACCOUNT_ID,
			debit: '1000.10',
		});
		const spread = await call('spread-budget-amount', {
			budgetId: BUDGET_ID,
			year: 2027,
			generalLedgerAccountId: ACCOUNT_ID,
			amount: '12000',
			spreadingTemplate: 'SEASON',
		});
		const deleted = await call('delete-budget-lines', {
			budgetId: BUDGET_ID,
			scope: 'account',
			year: 2027,
			generalLedgerAccountId: ACCOUNT_ID,
		});
		const withoutYear = await call('delete-budget-lines', { budgetId: BUDGET_ID, scope: 'year' });
		const budgetDeleted = await call('delete-budget', { id: BUDGET_ID });

		expect(created.isError, text(created as never)).toBeUndefined();
		expect(requests[1]).toMatchObject({
			method: 'POST',
			url: `${BASE}/budgets`,
			body: '{"code":"208","name":"Pglvum","description":"","useSystemPeriods":false}',
		});
		expect(line.isError, text(line as never)).toBeUndefined();
		expect(requests[3]).toMatchObject({
			method: 'POST',
			url: `${BASE}/budgets/${BUDGET_ID}/lines/2027/3/monetary/${ACCOUNT_ID}`,
			body: '{"debit":1000.10,"credit":0}',
		});
		expect(spread.isError, text(spread as never)).toBeUndefined();
		expect(requests[5]).toMatchObject({
			method: 'POST',
			url: `${BASE}/budgets/${BUDGET_ID}/spread/2027/monetary/${ACCOUNT_ID}`,
			body: '{"amount":12000,"spreadFor":"debit","spreadTemplate":"SEASON"}',
		});
		expect(deleted.isError, text(deleted as never)).toBeUndefined();
		expect(requests[6]).toMatchObject({
			method: 'DELETE',
			url: `${BASE}/budgets/${BUDGET_ID}/lines/2027/monetary/${ACCOUNT_ID}`,
		});
		expect(withoutYear.isError).toBe(true);
		expect(budgetDeleted.isError, text(budgetDeleted as never)).toBeUndefined();
		expect(requests[7]).toMatchObject({ method: 'DELETE', url: `${BASE}/budgets/${BUDGET_ID}` });
		expect(requests).toHaveLength(8);
	});

	it('exports and imports budget lines as CSV', async () => {
		const csv = 'Budget;General ledger\n208;8000\n';
		const { call, requests } = await connect({
			write: true,
			responses: [
				offices(),
				new Response(csv, {
					headers: { 'Content-Type': 'text/csv', 'Content-Disposition': 'attachment; filename=Budget.csv' },
				}),
				json('{"success":true,"error":null,"location":null,"data":{}}'),
			],
		});

		const exported = await call('export-budget', { budgetId: BUDGET_ID, year: 2027 });
		const imported = await call('import-budget-lines', { contents: csv });

		expect(requests[1]?.url).toBe(`${BASE}/budgets/${BUDGET_ID}/export/2027?fileType=csv`);
		expect((exported.content as { text: string }[])[1]?.text).toBe(csv);
		expect(imported.structuredContent).toMatchObject({ success: true, error: null });
		expect(requests[2]).toMatchObject({ method: 'POST', url: `${BASE}/budgets/import` });
		expect(requests[2]?.body).toContain(csv);
	});

	it('imports XLSX from base64, and fails when Twinfield refuses the file', async () => {
		const { call, requests } = await connect({
			write: true,
			responses: [offices(), json('{"success":false,"error":"Unknown budget 999","location":null,"data":{}}')],
		});

		const imported = await call('import-budget-lines', { contentsBase64: Buffer.from('PK').toString('base64') });

		expect(imported.isError).toBe(true);
		expect(imported.structuredContent).toMatchObject({ success: false, error: 'Unknown budget 999' });
		expect(requests[1]?.body).toContain('filename="Budgets.xlsx"');
		expect(requests[1]?.body).toContain('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
	});

	it('sends one code for a range with one end', async () => {
		const { call, requests } = await connect({ responses: [xmlResponse(budgetTotals)] });

		await call('get-budget-totals', { code: '001', year: 2025, generalLedgerAccountTo: '8000' });

		expect(requests[0]?.body).toContain('<a:Dim1From>8000</a:Dim1From><a:Dim1To>8000</a:Dim1To>');
	});
});
