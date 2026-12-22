import actions from '@solvebeam/twinfield-fixtures/rest/fixed-assets-actions.json?raw';
import classesGet from '@solvebeam/twinfield-fixtures/rest/fixed-assets-classes-get.json?raw';
import classesList from '@solvebeam/twinfield-fixtures/rest/fixed-assets-classes-list.json?raw';
import assetGet from '@solvebeam/twinfield-fixtures/rest/fixed-assets-get.json?raw';
import groupsGet from '@solvebeam/twinfield-fixtures/rest/fixed-assets-groups-get.json?raw';
import assetList from '@solvebeam/twinfield-fixtures/rest/fixed-assets-list.json?raw';
import methodActivate from '@solvebeam/twinfield-fixtures/soap/asset-method-activate.xml?raw';
import methodDeleteHidden from '@solvebeam/twinfield-fixtures/soap/asset-method-delete-hidden.xml?raw';
import methodRead from '@solvebeam/twinfield-fixtures/soap/asset-method-read.xml?raw';
import methodNotFound from '@solvebeam/twinfield-fixtures/soap/asset-method-read-not-found.xml?raw';
import methodSave from '@solvebeam/twinfield-fixtures/soap/asset-method-save.xml?raw';
import finderAssetMethods from '@solvebeam/twinfield-fixtures/soap/finder-asset-methods.xml?raw';
import finderFixedAssets from '@solvebeam/twinfield-fixtures/soap/finder-fixed-assets.xml?raw';
import officesPage1 from '@solvebeam/twinfield-fixtures/soap/finder-offices-with-id-page-1.xml?raw';
import officesPage2 from '@solvebeam/twinfield-fixtures/soap/finder-offices-with-id-page-2.xml?raw';
import assetActivate from '@solvebeam/twinfield-fixtures/soap/fixed-asset-activate.xml?raw';
import assetDelete from '@solvebeam/twinfield-fixtures/soap/fixed-asset-delete.xml?raw';
import assetRead from '@solvebeam/twinfield-fixtures/soap/fixed-asset-read.xml?raw';
import assetNotFound from '@solvebeam/twinfield-fixtures/soap/fixed-asset-read-not-found.xml?raw';
import assetSave from '@solvebeam/twinfield-fixtures/soap/fixed-asset-save.xml?raw';
import { describe, expect, it } from 'vitest';
import { connect, processXmlRequest, text, xmlResponse } from './helpers.js';

const soap = (write: boolean, ...responses: string[]) =>
	connect({ write, defaultOffice: '1000', responses: responses.map((xml) => xmlResponse(xml)) });

const json = (body: string): Response =>
	new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } });

/** The REST tools first look up the GUID of the office. */
const rest = (...responses: Response[]) =>
	connect({
		defaultOffice: '1000',
		responses: [xmlResponse(officesPage1), xmlResponse(officesPage2), ...responses],
	});

const ASSET_ID = 'e14c0b05-3f46-de68-d605-f12a857fd49d';
const CLASS_ID = '40872dec-7eec-9c33-3fc0-66bf17f5e736';
const GROUP_ID = '16fd2706-8baf-433b-82eb-8c7fada847da';

const writeTools = [
	'create-classic-fixed-asset',
	'update-classic-fixed-asset',
	'delete-classic-fixed-asset',
	'activate-classic-fixed-asset',
	'create-asset-method',
	'update-asset-method',
	'delete-asset-method',
	'activate-asset-method',
];

describe('asset tools', () => {
	it('only have the write tools with write on', async () => {
		const readOnly = (await (await connect({ defaultOffice: '1000' })).client.listTools()).tools.map(
			({ name }) => name,
		);
		const all = (await (await connect({ write: true, defaultOffice: '1000' })).client.listTools()).tools;

		expect(readOnly).toEqual(
			expect.arrayContaining(['search-classic-fixed-assets', 'get-asset-method', 'search-fixed-assets']),
		);

		for (const name of writeTools) {
			expect(readOnly, name).not.toContain(name);

			const tool = all.find((item) => item.name === name);

			expect(tool?.annotations?.readOnlyHint, name).toBe(false);
			expect(tool?.description, name).toContain('wait until they agree');

			if (name.startsWith('delete-')) {
				expect(tool?.description, name).toContain('cannot be undone');
			}
		}
	});

	it('searches and reads classic fixed assets', async () => {
		const { call, requests } = await soap(false, finderFixedAssets, assetRead);

		const search = await call('search-classic-fixed-assets', { group: 'VEHICLES' });
		const asset = await call('get-classic-fixed-asset', { code: '60010' });

		expect(search.isError, text(search)).toBeUndefined();
		expect(requests[0]).toContain('<string>dimtype</string><string>AST</string>');
		expect(requests[0]).toContain('<string>group</string><string>VEHICLES</string>');
		expect((search.structuredContent as { items: object[] }).items[0]).not.toHaveProperty('company');
		expect(asset.isError, text(asset)).toBeUndefined();
		expect(asset.structuredContent).toMatchObject({ code: '60010', assetStatus: 'active' });
	});

	it('creates, updates, deletes and activates a classic fixed asset', async () => {
		const { call, requests } = await soap(
			true,
			assetNotFound,
			assetSave,
			assetRead,
			assetSave,
			assetDelete,
			assetActivate,
		);

		const created = await call('create-classic-fixed-asset', {
			code: '60011',
			name: 'Delivery van',
			method: '5YLIN',
			costCenter: '00000',
			purchaseDate: '2026-03-15',
			depreciateFrom: '2026/04',
			freeTexts: { 1: 'VIN 123' },
		});

		expect(created.isError, text(created)).toBeUndefined();

		const request = processXmlRequest(requests[1]);

		expect(request).toContain('<code>60011</code><name>Delivery van</name>');
		expect(request).toContain('<substitutewith>00000</substitutewith>');
		expect(request).toContain('<method>5YLIN</method><beginperiod>2026/04</beginperiod>');
		expect(request).toContain('<freetext1>VIN 123</freetext1>');

		const updated = await call('update-classic-fixed-asset', { code: '60010', name: 'Van' });

		expect(updated.isError, text(updated)).toBeUndefined();
		expect(processXmlRequest(requests[3])).toContain('<code>60010</code><name>Van</name>');

		const deleted = await call('delete-classic-fixed-asset', { code: '60010' });

		expect(deleted.structuredContent).toEqual({ code: '60010', result: 'deleted' });
		expect(processXmlRequest(requests[4])).toContain('<dimension status="deleted">');
		expect((await call('activate-classic-fixed-asset', { code: '60010' })).isError).toBeUndefined();
		expect(processXmlRequest(requests[5])).toContain('<dimension status="active">');
	});

	it('searches and reads asset methods', async () => {
		const { call, requests } = await soap(false, finderAssetMethods, methodRead);

		const search = await call('search-asset-methods');
		const method = await call('get-asset-method', { code: 'MACHINE' });

		expect(search.isError, text(search)).toBeUndefined();
		expect(requests[0]).toContain('<type>ASM</type>');
		expect(method.structuredContent).toMatchObject({ code: 'MACHINE', calculationMethod: 'linear' });
	});

	it('creates, updates, deletes and activates an asset method', async () => {
		const { call, requests } = await soap(
			true,
			methodNotFound,
			methodSave,
			methodRead,
			methodRead,
			methodSave,
			methodRead,
			methodDeleteHidden,
			methodActivate,
		);

		const created = await call('create-asset-method', {
			code: 'MACHINE',
			name: 'Machines 5 jaar lineair',
			calculation: { method: 'linear', periods: 60 },
			depreciationStart: 'fromPurchaseDate',
			balanceAccounts: { purchaseValue: '0501', depreciation: '0135' },
			profitLossAccounts: { depreciation: '4730' },
			freeTexts: [{ id: 2, label: 'Catalogue value', type: 'amount' }],
		});

		expect(created.isError, text(created)).toBeUndefined();
		expect(processXmlRequest(requests[1])).toBe(
			'<assetmethod><office>1000</office><code>MACHINE</code><name>Machines 5 jaar lineair</name><shortname/>' +
				'<calcmethod>linear</calcmethod><nrofperiods>60</nrofperiods>' +
				'<depreciatereconciliation>from_purchase_date</depreciatereconciliation>' +
				'<balanceaccounts><purchasevaluegroup/><purchasevalue>0501</purchasevalue><depreciationgroup/>' +
				'<depreciation>0135</depreciation><assetstoactivate/><reconciliation/><tobeinvoiced/></balanceaccounts>' +
				'<profitlossaccounts><depreciation>4730</depreciation><sales/><reconciliation/></profitlossaccounts>' +
				'<freetexts><freetext id="1" type="text"/><freetext id="2" type="amount">Catalogue value</freetext>' +
				'<freetext id="3" type="text"/><freetext id="4" type="text"/><freetext id="5" type="text"/></freetexts>' +
				'</assetmethod>',
		);

		const updated = await call('update-asset-method', { code: 'MACHINE', profitLossAccounts: { sales: '8900' } });

		expect(updated.isError, text(updated)).toBeUndefined();
		expect(processXmlRequest(requests[4])).toContain('<sales>8900</sales>');

		const deleted = await call('delete-asset-method', { code: 'MACHINE' });

		expect(deleted.structuredContent).toEqual({ code: 'MACHINE', result: 'hidden' });
		expect((await call('activate-asset-method', { code: 'MACHINE' })).isError).toBeUndefined();
		expect(processXmlRequest(requests[7])).toContain('<assetmethod status="active">');
	});

	it('searches and gets fixed assets of the new module', async () => {
		const { call } = await rest(json(assetList), json(assetGet), json(actions));

		const search = await call('search-fixed-assets', { pattern: '60*', status: 'active', regime: 'fiscal' });

		expect(search.isError, text(search)).toBeUndefined();
		expect((search.structuredContent as { items: object[] }).items[0]).not.toHaveProperty('company');

		const asset = await call('get-fixed-asset', { id: ASSET_ID, actions: true });

		expect(asset.isError, text(asset)).toBeUndefined();
		expect(asset.structuredContent).toMatchObject({ id: ASSET_ID });
		expect((asset.structuredContent as { actions: unknown[] }).actions.length).toBeGreaterThan(0);
	});

	it('lists and gets classes and groups', async () => {
		const { call } = await rest(
			json(classesList),
			json(classesGet),
			json(`{"items":[{"id":"${GROUP_ID}","name":"Vehicles"}],"total":1,"filteredTotal":1}`),
			json(groupsGet),
		);

		const classes = await call('list-fixed-asset-classes', { pattern: 'O*', orderBy: 'name' });
		const fixedAssetClass = await call('get-fixed-asset-class', { id: CLASS_ID });
		const groups = await call('list-fixed-asset-groups');
		const group = await call('get-fixed-asset-group', { id: GROUP_ID });

		expect((classes.structuredContent as { items: unknown[] }).items).toHaveLength(7);
		expect(fixedAssetClass.structuredContent).toMatchObject({ id: CLASS_ID });
		expect(groups.structuredContent).toMatchObject({ items: [{ id: GROUP_ID, name: 'Vehicles' }] });
		expect(group.isError, text(group)).toBeUndefined();
	});

	it('queues and gets a reconciliation report', async () => {
		const base = 'https://example.twinfield.com/Api/organisations/x/companies/y/fixedassets';
		const { call } = await rest(
			new Response(null, { status: 202, headers: { Location: `${base}/backgroundreports/42/status` } }),
			new Response(null, { status: 200 }),
			new Response(null, { status: 303, headers: { Location: 'download' } }),
			json('{"lines":[]}'),
		);

		const queued = await call('queue-fixed-asset-reconciliation-report', { period: '2026/12', regime: 'fiscal' });

		expect(queued.structuredContent).toEqual({ reportId: '42' });
		expect((await call('get-fixed-asset-reconciliation-report', { reportId: '42' })).structuredContent).toEqual({
			reportId: '42',
			ready: false,
		});
		expect((await call('get-fixed-asset-reconciliation-report', { reportId: '42' })).structuredContent).toEqual({
			reportId: '42',
			ready: true,
			fileName: 'reconciliation-report.json',
			report: { lines: [] },
		});
	});
});
