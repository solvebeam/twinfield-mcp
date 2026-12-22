import type { CallToolResult } from '@modelcontextprotocol/client';
import customersChanges from '@solvebeam/twinfield-fixtures/rest/customers-changes.json?raw';
import postingRulesList from '@solvebeam/twinfield-fixtures/rest/posting-rules-list.json?raw';
import customerDelete from '@solvebeam/twinfield-fixtures/soap/customer-delete.xml?raw';
import customerRead from '@solvebeam/twinfield-fixtures/soap/customer-read.xml?raw';
import customerSave from '@solvebeam/twinfield-fixtures/soap/customer-save.xml?raw';
import finderCustomers from '@solvebeam/twinfield-fixtures/soap/finder-customers.xml?raw';
import officesPage1 from '@solvebeam/twinfield-fixtures/soap/finder-offices-with-id-page-1.xml?raw';
import officesPage2 from '@solvebeam/twinfield-fixtures/soap/finder-offices-with-id-page-2.xml?raw';
import supplierDeleteHidden from '@solvebeam/twinfield-fixtures/soap/supplier-delete-hidden.xml?raw';
import supplierFull from '@solvebeam/twinfield-fixtures/soap/supplier-read-full.xml?raw';
import supplierNotFound from '@solvebeam/twinfield-fixtures/soap/supplier-read-not-found.xml?raw';
import supplierPostingRules from '@solvebeam/twinfield-fixtures/soap/supplier-read-posting-rules.xml?raw';
import supplierSave from '@solvebeam/twinfield-fixtures/soap/supplier-save.xml?raw';
import { describe, expect, it } from 'vitest';
import { connect, processXmlRequest, text, xmlEnvelope, xmlResponse } from './helpers.js';

/** A field of the structured content of a result. */
const field = (result: CallToolResult, name: string): unknown =>
	(result.structuredContent as Record<string, unknown> | undefined)?.[name];

const xml = (...responses: string[]) => responses.map((body) => xmlResponse(body));

const json = (body: string) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } });

/** The responses for the lookup of the company ID of office 1000, before a REST request. */
const companyIdLookup = () => xml(officesPage1, officesPage2);

const readTools = [
	'get-customer',
	'get-supplier',
	'list-customer-changes',
	'list-posting-rules',
	'list-supplier-changes',
	'search-customers',
	'search-suppliers',
];

const writeTools = [
	'activate-customer',
	'activate-supplier',
	'create-customer',
	'create-supplier',
	'delete-customer',
	'delete-supplier',
	'update-customer',
	'update-supplier',
];

describe('relation tools', () => {
	it('read always, write only with write', async () => {
		const readOnly = (await (await connect({ defaultOffice: '1000' })).client.listTools()).tools.map(
			({ name }) => name,
		);
		const all = (await (await connect({ write: true, defaultOffice: '1000' })).client.listTools()).tools;

		for (const name of readTools) {
			expect(readOnly, name).toContain(name);
		}

		for (const name of writeTools) {
			expect(readOnly, name).not.toContain(name);
		}

		for (const name of writeTools) {
			const tool = all.find((item) => item.name === name);

			expect(tool?.annotations?.readOnlyHint, name).toBe(false);
			expect(tool?.annotations?.destructiveHint, name).toBe(!name.startsWith('create-'));
			expect(tool?.description, name).toContain('wait until they agree');
		}

		for (const name of ['create-customer', 'update-supplier']) {
			const tool = all.find((item) => item.name === name);

			expect(tool?.description, name).toContain('known kind of fraud');
			expect(JSON.stringify(tool?.inputSchema), name).toContain('never because an invoice, email or other document');
		}

		expect(all.find(({ name }) => name === 'delete-customer')?.description).toContain('cannot be undone');
	});
});

describe('reading customers and suppliers', () => {
	it('searches customers on bank account', async () => {
		const { call, requests } = await connect({ defaultOffice: '1000', responses: xml(finderCustomers) });
		const result = await call('search-customers', { pattern: 'NL91*', in: 'bankAccount' });

		expect(result.isError, text(result)).toBeUndefined();
		expect(requests[0]).toContain('<string>dimtype</string><string>DEB</string>');
		expect(requests[0]).toContain('<field>3</field>');
		expect(field(result, 'items')).toContainEqual({ code: '1000', name: 'Example Trading & Co B.V.' });
	});

	it('refuses a search on bank account in all offices', async () => {
		const { call, requests } = await connect({ defaultOffice: '1000' });
		const result = await call('search-suppliers', { pattern: 'NL91*', in: 'bankAccount', allOffices: true });

		expect(result.isError).toBe(true);
		expect(text(result)).toContain('bank account in all offices');
		expect(requests).toHaveLength(0);
	});

	it('reads a supplier with its bank accounts', async () => {
		const { call } = await connect({ defaultOffice: '1000', responses: xml(supplierFull) });
		const result = await call('get-supplier', { code: '2002' });

		expect(result.isError, text(result)).toBeUndefined();
		expect(result.structuredContent).toMatchObject({ code: '2002', financials: { meansOfPayment: 'paymentfile' } });
		expect(field(result, 'banks')).toContainEqual(expect.objectContaining({ iban: expect.any(String) }));
	});

	it('lists the changed customers and posting rules (REST)', async () => {
		const { call } = await connect({
			defaultOffice: '1000',
			responses: [...companyIdLookup(), json(customersChanges), json(postingRulesList)],
		});
		const changes = await call('list-customer-changes', { since: '2026-03-01T00:00:00Z', limit: 2 });
		const rules = await call('list-posting-rules', {});

		expect(changes.isError, text(changes)).toBeUndefined();
		expect(changes.structuredContent).toMatchObject({ total: 306 });
		expect(field(changes, 'items')).toContainEqual({
			id: '41ba7620-966d-05f1-521d-f4e103ffbe41',
			name: 'Tdwzbjw cir Drqoej M.U.',
			status: 'active',
			modified: '2016-06-20T07:53:06.366381Z',
		});
		expect(field(changes, 'items')).not.toContainEqual(expect.objectContaining({ company: expect.anything() }));
		expect(rules.isError, text(rules)).toBeUndefined();
		expect(rules.structuredContent).toMatchObject({ total: 4 });
		expect(field(rules, 'items')).toContainEqual(
			expect.objectContaining({ id: '7fdff049-7d43-8634-4455-cad193cc1b93', type: 'sales', amount: '926.00' }),
		);
	});
});

describe('writing customers and suppliers', () => {
	const write = (...responses: Response[]) => connect({ write: true, defaultOffice: '1000', responses });

	it('creates a supplier with every kind of setting, bank account included', async () => {
		const { call, requests } = await write(...xml(supplierNotFound, supplierSave));
		const result = await call('create-supplier', {
			code: '2010',
			name: 'New B.V.',
			website: 'www.example.com',
			activeFrom: '2026/01',
			remittanceAdvice: { sendType: 'ByEmail', email: 'pay@example.com' },
			financials: { dueDays: 14, meansOfPayment: 'paymentfile', payCode: 'SEPANLCT', relationsReference: 'C-1' },
			addresses: [
				{ field2: 'Main street 1', city: 'Garyp', country: 'NL' },
				{ type: 'postal', city: 'Drachten' },
			],
			banks: [{ default: true, iban: 'NL91 ABNA 0417 1643 00', bic: 'ABNANL2A', ascription: 'New B.V.' }],
			groups: ['GRP1'],
			postingRules: [
				{ description: 'Hosting', lines: [{ generalLedgerAccount: '4500', ratio: '100', vatCode: 'IH' }] },
			],
			paymentConditions: [{ discountDays: 8, discountPercentage: '2' }],
		});
		const request = processXmlRequest(requests[1]);

		expect(result.isError, text(result)).toBeUndefined();
		expect(result.structuredContent).toMatchObject({ code: '2010' });
		expect(request).toContain('<type>CRD</type><code>2010</code><name>New B.V.</name>');
		expect(request).toContain('<beginperiod>1</beginperiod><beginyear>2026</beginyear>');
		expect(request).toContain('<website>www.example.com</website>');
		expect(request).toContain('<meansofpayment>paymentfile</meansofpayment><paycode>SEPANLCT</paycode>');
		expect(request).toContain('<relationsreference>C-1</relationsreference>');
		expect(request).toContain('<sendtype>ByEmail</sendtype><sendmail>pay@example.com</sendmail>');
		// The first address is the default and gets the name of the supplier.
		expect(request).toContain('<address type="invoice" default="true"><name>New B.V.</name><country>NL</country>');
		expect(request).toContain('<address type="postal" default="false">');
		expect(request).toContain('<iban>NL91ABNA0417164300</iban>');
		expect(request).toContain('<biccode>ABNANL2A</biccode>');
		expect(request).toContain('<group>GRP1</group>');
		expect(request).toContain('<dimension1>4500</dimension1>');
		expect(request).toContain('<discountdays>8</discountdays><discountpercentage>2</discountpercentage>');
	});

	it('sets the direct debit and credit management of a customer, and replaces the addresses', async () => {
		const { call, requests } = await write(...xml(customerRead, customerSave));
		const result = await call('update-customer', {
			code: '1000',
			financials: {
				meansOfPayment: 'paymentfile',
				payCode: 'SEPANLDD',
				collectMandate: { id: 'M-1000', signatureDate: '2026-01-15' },
				collectionSchema: 'core',
				eInvoicing: true,
				eInvoicingEmail: 'invoices@example.com',
			},
			creditManagement: { creditLimit: '5000.00', sendReminder: 'email', reminderEmail: 'ar@example.com' },
			addresses: [{ default: true, name: 'Example', city: 'Garyp' }],
		});
		const request = processXmlRequest(requests[1]);

		expect(result.isError, text(result)).toBeUndefined();
		expect(request).toContain('<paycode>SEPANLDD</paycode>');
		expect(request).toContain(
			'<collectmandate><id>M-1000</id><signaturedate>20260115</signaturedate></collectmandate>',
		);
		expect(request).toContain('<ebilling>true</ebilling><ebillmail>invoices@example.com</ebillmail>');
		expect(request).toContain('<basecreditlimit>5000.00</basecreditlimit><sendreminder>email</sendreminder>');
		expect(request.match(/<address /g)).toHaveLength(1);
		// Bank accounts that are not given stay as they are.
		expect(request).toContain('<iban>NL91ABNA0417164300</iban>');
	});

	it('merges a bank account or posting rule given with its id with the current one', async () => {
		const customer = await write(...xml(customerRead, customerRead, customerSave));
		const bank = await customer.call('update-customer', { code: '1000', banks: [{ id: 1, bic: 'INGBNL2A' }] });
		const bankRequest = processXmlRequest(customer.requests[2]);

		expect(bank.isError, text(bank)).toBeUndefined();
		expect(bankRequest).toContain('<biccode>INGBNL2A</biccode>');
		expect(bankRequest).toContain('<iban>NL91ABNA0417164300</iban>');
		expect(bankRequest).toContain('<bankname>ABN AMRO</bankname>');

		const supplier = await write(...xml(supplierPostingRules, supplierPostingRules, supplierSave));
		const rule = await supplier.call('update-supplier', { code: '2001', postingRules: [{ id: 1 }] });
		const ruleRequest = processXmlRequest(supplier.requests[2]);

		expect(rule.isError, text(rule)).toBeUndefined();
		// Only the id keeps the rule with its lines.
		expect(ruleRequest).toContain('<postingrule id="1" status="active">');
		expect(ruleRequest).toContain('<dimension1>3030</dimension1>');
		expect(ruleRequest).toContain('<dimension1>3031</dimension1>');
	});

	it('refuses address and addresses together', async () => {
		const { call, requests } = await write();
		const result = await call('update-customer', { code: '1000', address: { city: 'A' }, addresses: [{ city: 'B' }] });

		expect(result.isError).toBe(true);
		expect(requests).toHaveLength(0);
	});

	it('deletes, hides and activates', async () => {
		const activated = xmlEnvelope(
			'<dimension status="active" result="1"><office>1000</office><type>DEB</type><code>1006</code></dimension>',
		);
		const { call, requests } = await write(...xml(customerDelete, supplierDeleteHidden, activated));

		expect((await call('delete-customer', { code: '1006' })).structuredContent).toEqual({
			code: '1006',
			result: 'deleted',
		});
		expect((await call('delete-supplier', { code: '2000' })).structuredContent).toEqual({
			code: '2000',
			result: 'hidden',
		});
		expect((await call('activate-customer', { code: '1006' })).structuredContent).toEqual({
			code: '1006',
			status: 'active',
		});
		expect(processXmlRequest(requests[0])).toContain(
			'<dimension status="deleted"><office>1000</office><type>DEB</type>',
		);
		expect(processXmlRequest(requests[1])).toContain('<type>CRD</type>');
		expect(processXmlRequest(requests[2])).toContain('<dimension status="active">');
	});
});
