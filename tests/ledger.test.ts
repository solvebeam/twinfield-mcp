import ledgerAccountsGet from '@solvebeam/twinfield-fixtures/rest/ledger-accounts-get.json?raw';
import ledgerAccountsList from '@solvebeam/twinfield-fixtures/rest/ledger-accounts-list.json?raw';
import costCenterRead from '@solvebeam/twinfield-fixtures/soap/cost-center-read.xml?raw';
import costCenterNotFound from '@solvebeam/twinfield-fixtures/soap/cost-center-read-not-found.xml?raw';
import costCenterSave from '@solvebeam/twinfield-fixtures/soap/cost-center-save.xml?raw';
import groupDelete from '@solvebeam/twinfield-fixtures/soap/dimension-group-delete.xml?raw';
import groupEmpty from '@solvebeam/twinfield-fixtures/soap/dimension-group-empty.xml?raw';
import groupRead from '@solvebeam/twinfield-fixtures/soap/dimension-group-read.xml?raw';
import groupSave from '@solvebeam/twinfield-fixtures/soap/dimension-group-save.xml?raw';
import typeRead from '@solvebeam/twinfield-fixtures/soap/dimension-type-read.xml?raw';
import typeSave from '@solvebeam/twinfield-fixtures/soap/dimension-type-save.xml?raw';
import finderGroupsNl from '@solvebeam/twinfield-fixtures/soap/finder-dimension-groups-nl.xml?raw';
import finderGroupsNl2 from '@solvebeam/twinfield-fixtures/soap/finder-dimension-groups-nl-2.xml?raw';
import finderAccounts from '@solvebeam/twinfield-fixtures/soap/finder-general-ledger-accounts.xml?raw';
import officesPage1 from '@solvebeam/twinfield-fixtures/soap/finder-offices-with-id-page-1.xml?raw';
import officesPage2 from '@solvebeam/twinfield-fixtures/soap/finder-offices-with-id-page-2.xml?raw';
import accountActivate from '@solvebeam/twinfield-fixtures/soap/general-ledger-account-activate.xml?raw';
import accountDeleteHidden from '@solvebeam/twinfield-fixtures/soap/general-ledger-account-delete-hidden.xml?raw';
import accountReadFull from '@solvebeam/twinfield-fixtures/soap/general-ledger-account-read-full.xml?raw';
import accountNotFound from '@solvebeam/twinfield-fixtures/soap/general-ledger-account-read-not-found.xml?raw';
import accountReadPnl from '@solvebeam/twinfield-fixtures/soap/general-ledger-account-read-profit-and-loss.xml?raw';
import accountSave from '@solvebeam/twinfield-fixtures/soap/general-ledger-account-save.xml?raw';
import hierarchyBind from '@solvebeam/twinfield-fixtures/soap/hierarchies-bind.xml?raw';
import hierarchyDelete from '@solvebeam/twinfield-fixtures/soap/hierarchies-delete.xml?raw';
import hierarchyGet from '@solvebeam/twinfield-fixtures/soap/hierarchies-get.xml?raw';
import hierarchyUnknown from '@solvebeam/twinfield-fixtures/soap/hierarchies-get-unknown.xml?raw';
import hierarchyHide from '@solvebeam/twinfield-fixtures/soap/hierarchies-hide.xml?raw';
import hierarchySave from '@solvebeam/twinfield-fixtures/soap/hierarchies-save.xml?raw';
import hierarchySearch from '@solvebeam/twinfield-fixtures/soap/hierarchies-search.xml?raw';
import { describe, expect, it } from 'vitest';
import { connect, processXmlRequest, text, xmlResponse } from './helpers.js';

const soap = (write: boolean, ...responses: string[]) =>
	connect({ write, defaultOffice: '1000', responses: responses.map((xml) => xmlResponse(xml)) });

const json = (body: string): Response =>
	new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } });

const writeTools = [
	'create-general-ledger-account',
	'update-general-ledger-account',
	'delete-general-ledger-account',
	'activate-general-ledger-account',
	'create-cost-center',
	'update-cost-center',
	'delete-cost-center',
	'activate-cost-center',
	'update-dimension-type',
	'create-dimension-group',
	'update-dimension-group',
	'delete-dimension-group',
	'create-hierarchy',
	'update-hierarchy',
	'bind-hierarchy-accounts',
	'unbind-hierarchy-accounts',
	'hide-hierarchy',
	'delete-hierarchy',
];

describe('ledger tools', () => {
	it('only have the write tools with write on', async () => {
		const readOnly = (await (await connect({ defaultOffice: '1000' })).client.listTools()).tools.map(
			({ name }) => name,
		);
		const all = (await (await connect({ write: true, defaultOffice: '1000' })).client.listTools()).tools;

		expect(readOnly).toContain('search-general-ledger-accounts');
		expect(readOnly).toContain('get-hierarchy');
		expect(readOnly).toContain('search-ledger-accounts');

		for (const name of writeTools) {
			expect(readOnly, name).not.toContain(name);

			const tool = all.find((item) => item.name === name);

			expect(tool?.annotations?.readOnlyHint, name).toBe(false);
			expect(tool?.description, name).toContain('wait until they agree');

			if (/^(delete|hide)-/.test(name)) {
				expect(tool?.description, name).toContain('cannot be undone');
				expect(tool?.annotations?.destructiveHint, name).toBe(true);
			}
		}
	});

	it('searches general ledger accounts without repeating the company', async () => {
		const { call, requests } = await soap(false, finderAccounts);

		const result = await call('search-general-ledger-accounts', { type: 'PNL', pattern: '8*', searchIn: 'code' });

		expect(result.isError, text(result)).toBeUndefined();
		expect(result.structuredContent).toEqual({
			totalRows: 2,
			offset: 0,
			items: [
				{ code: '8000', name: 'Omzet', hidden: false },
				{ code: '8010', name: 'Omzet diensten', hidden: false },
			],
		});
		expect(requests[0]).toContain('<string>dimtype</string><string>PNL</string>');
	});

	it('gets an account, looking in both types without a type', async () => {
		const { call, requests } = await soap(false, accountNotFound, accountReadFull, accountReadFull);

		const result = await call('get-general-ledger-account', { code: '8010' });

		expect(result.isError, text(result)).toBeUndefined();
		expect(result.structuredContent).toMatchObject({ code: '8010', type: 'PNL', subAnalysis: 'required' });
		expect(result.structuredContent).not.toHaveProperty('company');
		expect(processXmlRequest(requests[0])).toContain('<dimtype>BAS</dimtype>');
		expect(processXmlRequest(requests[1])).toContain('<dimtype>PNL</dimtype>');
	});

	it('creates, updates, deletes and activates an account', async () => {
		const { call, requests } = await soap(
			true,
			accountNotFound,
			accountSave,
			accountReadPnl,
			accountSave,
			accountDeleteHidden,
			accountActivate,
		);

		const created = await call('create-general-ledger-account', {
			type: 'PNL',
			code: '8010',
			name: 'Omzet diensten',
			shortName: 'Diensten',
			subAnalysis: 'required',
			childValidations: [{ type: 'type', value: 'KPL' }],
			groups: ['REVENUE'],
		});

		expect(created.isError, text(created)).toBeUndefined();
		expect(processXmlRequest(requests[1])).toBe(
			'<dimension><office>1000</office><type>PNL</type><code>8010</code><name>Omzet diensten</name>' +
				'<shortname>Diensten</shortname><financials><subanalyse>true</subanalyse><childvalidations>' +
				'<childvalidation type="type" level="2">KPL</childvalidation></childvalidations></financials>' +
				'<groups><group>REVENUE</group></groups></dimension>',
		);

		const updated = await call('update-general-ledger-account', { type: 'PNL', code: '8000', vatCode: 'VH' });

		expect(updated.isError, text(updated)).toBeUndefined();
		expect(processXmlRequest(requests[3])).toContain('<vatcode fixed="false">VH</vatcode>');

		const deleted = await call('delete-general-ledger-account', { type: 'PNL', code: '8000' });

		expect(deleted.structuredContent).toEqual({ code: '8000', result: 'hidden' });
		expect(processXmlRequest(requests[4])).toContain('<dimension status="deleted">');

		const activated = await call('activate-general-ledger-account', { type: 'PNL', code: '8000' });

		expect(activated.isError, text(activated)).toBeUndefined();
		expect(processXmlRequest(requests[5])).toContain('<dimension status="active">');
	});

	it('creates and updates a cost center', async () => {
		const { call, requests } = await soap(true, costCenterNotFound, costCenterSave, costCenterRead, costCenterSave);

		await call('create-cost-center', { code: '200', name: 'Marketing' });
		const updated = await call('update-cost-center', { code: '100', name: 'Research' });

		expect(updated.isError, text(updated)).toBeUndefined();
		expect(processXmlRequest(requests[1])).toBe(
			'<dimension><office>1000</office><type>KPL</type><code>200</code><name>Marketing</name></dimension>',
		);
		expect(processXmlRequest(requests[3])).toContain('<code>100</code><name>Research</name>');
	});

	it('reads a dimension type and checks a code against its mask', async () => {
		const { call } = await soap(false, typeRead);

		const result = await call('get-dimension-type', { code: 'DEB', checkCode: 'ABC' });

		expect(result.isError, text(result)).toBeUndefined();
		expect(result.structuredContent).toMatchObject({ code: 'DEB', checkCode: 'ABC', codeMatchesMask: false });
	});

	it('updates a dimension type', async () => {
		const { call, requests } = await soap(true, typeRead, typeSave);

		const result = await call('update-dimension-type', { code: 'DEB', addressLabels: { field6: 'IBAN' } });

		expect(result.isError, text(result)).toBeUndefined();
		expect(processXmlRequest(requests[1])).toContain('<label6>IBAN</label6>');
	});

	it('creates, updates and deletes a dimension group', async () => {
		const { call, requests } = await soap(
			true,
			finderGroupsNl2,
			groupSave,
			finderGroupsNl,
			groupRead,
			groupRead,
			finderGroupsNl,
			groupEmpty,
			groupDelete,
		);

		const created = await call('create-dimension-group', {
			code: 'KEY-ACCOUNTS',
			name: 'Key accounts',
			dimensions: [{ type: 'DEB', code: '1000' }],
		});

		expect(created.isError, text(created)).toBeUndefined();
		expect(processXmlRequest(requests[1])).toContain('<dimension><type>DEB</type><code>1000</code></dimension>');

		const updated = await call('update-dimension-group', {
			code: 'NL-CUSTOMERS',
			add: [{ type: 'DEB', code: '1003' }],
		});

		expect(updated.isError, text(updated)).toBeUndefined();
		expect(processXmlRequest(requests[4])).toContain('<dimension><type>DEB</type><code>1003</code></dimension>');

		const deleted = await call('delete-dimension-group', { code: 'NL-CUSTOMERS' });

		expect(deleted.structuredContent).toEqual({ code: 'NL-CUSTOMERS', status: 'deleted' });
		expect(processXmlRequest(requests[7])).toContain('<dimensiongroup status="deleted">');
	});

	it('searches and reads reporting structures', async () => {
		const { call, requests } = await soap(false, hierarchySearch, hierarchyGet);

		const search = await call('search-hierarchies');
		const result = await call('get-hierarchy', { code: 'HPDMHJ_BT', tree: true });

		expect((search.structuredContent as { items: unknown[] }).items[0]).toEqual({
			code: 'HPDMHJ_BT',
			name: 'Zazfyq qoubpkksbpulketceyn',
		});
		expect(requests[1]).toContain('<Load><hierarchyCode>HPDMHJ_BT</hierarchyCode></Load>');
		expect(result.structuredContent).toMatchObject({ code: 'HPDMHJ_BT', rootNode: { id: 3360 } });
		expect((result.structuredContent as { tree: string }).tree).toContain('PIP186');
	});

	it('creates, updates, binds, hides and deletes reporting structures', async () => {
		const load = hierarchySave.replaceAll('SaveResponse', 'LoadResponse').replaceAll('SaveResult', 'LoadResult');
		const { call, requests } = await soap(
			true,
			hierarchyUnknown,
			hierarchySave,
			load,
			hierarchySave,
			hierarchyGet,
			hierarchyBind,
			hierarchyHide,
			hierarchyDelete,
		);

		const created = await call('create-hierarchy', {
			code: 'MGMT',
			name: 'Management report',
			nodes: [
				{ code: 'R', name: 'Revenue', accounts: [{ type: 'PNL', code: '8000' }] },
				{ code: 'R1', name: 'Services', parent: 'R' },
			],
			accessRights: [{ type: 'edit', userCode: 'SUPER' }, { type: 'use' }],
		});

		expect(created.isError, text(created)).toBeUndefined();
		expect(requests[1]).toContain(
			'<HierarchyNode><Code>R</Code><Name>Revenue</Name><Accounts><HierarchyAccount><Type>PNL</Type><Code>8000</Code><BalanceType>Balance</BalanceType></HierarchyAccount></Accounts><ChildNodes><HierarchyNode><Code>R1</Code>',
		);

		const updated = await call('update-hierarchy', {
			code: 'MGMT',
			description: 'For the board',
			addNodes: [{ code: 'C', name: 'Costs' }],
		});

		expect(updated.isError, text(updated)).toBeUndefined();
		expect(requests[3]).toContain('<Description>For the board</Description><RootNode><Id>9001</Id>');
		expect(requests[3]).toContain('<Code>C</Code><Name>Costs</Name>');

		const bound = await call('bind-hierarchy-accounts', {
			hierarchy: 'HPDMHJ_BT',
			node: 'PIP186',
			accounts: [{ type: 'BAS', code: '1100', balanceType: 'credit' }],
		});

		expect(bound.isError, text(bound)).toBeUndefined();
		expect(requests[5]).toContain('<BalanceType>Credit</BalanceType>');

		expect((await call('hide-hierarchy', { code: 'MGMT' })).isError).toBeUndefined();
		expect(requests[6]).toContain('<Hide><hierarchyCode>MGMT</hierarchyCode></Hide>');
		expect((await call('delete-hierarchy', { code: 'MGMT' })).isError).toBeUndefined();
		expect(requests[7]).toContain('<Delete><hierarchyCode>MGMT</hierarchyCode></Delete>');
	});

	it('searches and gets ledger accounts on the REST API', async () => {
		const { call } = await connect({
			defaultOffice: '1000',
			responses: [
				xmlResponse(officesPage1),
				xmlResponse(officesPage2),
				json(ledgerAccountsList),
				json(ledgerAccountsGet),
			],
		});

		const search = await call('search-ledger-accounts', { pattern: '17*', types: ['balance'], limit: 5 });

		expect(search.isError, text(search)).toBeUndefined();
		expect(search.structuredContent).toMatchObject({ total: 2799, filteredTotal: 2778, hasMore: true });
		expect((search.structuredContent as { items: object[] }).items[0]).not.toHaveProperty('company');

		const account = await call('get-ledger-account', { id: 'eaa7d23d-3182-ebbc-32f3-b62b55b1e3ba' });

		expect(account.isError, text(account)).toBeUndefined();
		expect(account.structuredContent).toHaveProperty('code');
	});
});
