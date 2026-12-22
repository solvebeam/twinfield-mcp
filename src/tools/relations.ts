import type { McpServer } from '@modelcontextprotocol/server';
import {
	type Address,
	type AddressInput,
	type CustomerResource,
	defaultAddress,
	type SupplierResource,
} from '@solvebeam/twinfield';
import { z } from 'zod';
import { companyClient, officeParameter, type ToolContext } from '../context.js';
import { jsonResult, run } from '../result.js';
import { create, update, writeRules } from './write.js';

/**
 * Bank accounts and payment methods are left out on purpose. A forged invoice that gets an assistant to change the
 * IBAN of a supplier is a known kind of fraud, so a person does that in Twinfield.
 */
const noBankAccounts =
	'Bank accounts and payment methods cannot be set here, to prevent invoice fraud: the user does that in Twinfield. Tell the user when an IBAN was given.';

const addressFields = {
	attention: z.string().max(128).optional().describe('Attention of.'),
	street: z.string().max(128).optional().describe('Street and number.'),
	postcode: z.string().max(16).optional(),
	city: z.string().max(40).optional(),
	country: z
		.string()
		.regex(/^[A-Z]{2}$/)
		.optional()
		.describe('ISO country code, e.g. `NL`.'),
	telephone: z.string().max(25).optional(),
	email: z.string().max(200).optional(),
	vatNumber: z.string().max(128).optional(),
	chamberOfCommerceNumber: z.string().max(128).optional(),
};

const address = z.object(addressFields);

const relationFields = {
	website: z.string().max(40).optional(),
	dueDays: z.number().int().min(0).max(999).optional().describe('Payment term in days.'),
	vatCode: z.string().optional().describe('Default VAT code, e.g. `VH` for a customer or `IH` for a supplier.'),
};

type AddressValues = z.infer<typeof address>;

function addressInput(values: AddressValues): Partial<AddressInput> {
	const { attention, street, vatNumber, chamberOfCommerceNumber, ...rest } = values;

	return definedOnly({
		...rest,
		field1: attention,
		field2: street,
		field4: vatNumber,
		field5: chamberOfCommerceNumber,
	});
}

/** The addresses with the values changed in the default one. Twinfield replaces the whole list, so all are sent. */
function changedAddresses(addresses: readonly Address[], name: string, values: AddressValues): AddressInput[] {
	const current = defaultAddress({ addresses });

	return current === undefined
		? [{ type: 'invoice', default: true, name, ...addressInput(values) }]
		: addresses.map((item) => (item.id === current.id ? { ...item, ...addressInput(values) } : item));
}

function definedOnly<T extends object>(values: T): Partial<T> {
	return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined)) as Partial<T>;
}

export function registerRelationTools(server: McpServer, context: ToolContext): void {
	for (const kind of ['customer', 'supplier'] as const) {
		const relations = (office: string | undefined): CustomerResource | SupplierResource => {
			const company = companyClient(context, office);

			return kind === 'customer' ? company.customers : company.suppliers;
		};
		const type = kind === 'customer' ? 'DEB' : 'CRD';

		server.registerTool(
			`create-${kind}`,
			{
				title: `Create ${kind}`,
				description: `Add a ${kind}. Check first with finder-search (type \`DIM\`, option \`dimtype\` \`${type}\`) whether it already exists.

${noBankAccounts}

${writeRules}`,
				inputSchema: z.object({
					office: officeParameter,
					name: z.string().min(1).max(80),
					code: z.string().max(16).optional().describe('Leave it out to get the next free code.'),
					...relationFields,
					address: address.optional().describe('The invoice address.'),
				}),
				annotations: create,
			},
			({ office, name, code, website, dueDays, vatCode, address }) =>
				run(async () =>
					jsonResult(
						await relations(office).create({
							name,
							code,
							website,
							financials: { dueDays, vatCode },
							addresses:
								address === undefined
									? undefined
									: [{ type: 'invoice', default: true, name, ...addressInput(address) }],
						}),
					),
				),
		);

		server.registerTool(
			`update-${kind}`,
			{
				title: `Update ${kind}`,
				description: `Change a ${kind}. Give only what changes; everything else stays as it is. \`address\` changes the default address.

Read the ${kind} first, and show the user the old and the new values. ${noBankAccounts}

${writeRules}`,
				inputSchema: z.object({
					office: officeParameter,
					code: z.string().min(1).describe(`Code of the ${kind}.`),
					name: z.string().min(1).max(80).optional(),
					...relationFields,
					address: address.optional().describe('The values that change in the default address.'),
				}),
				annotations: update,
			},
			({ office, code, name, website, dueDays, vatCode, address }) =>
				run(async () => {
					const client = relations(office);
					let addresses: AddressInput[] | undefined;

					if (address !== undefined) {
						const current = await client.get(code);

						addresses = changedAddresses(current.addresses, name ?? current.name, address);
					}

					return jsonResult(await client.update(code, { name, website, financials: { dueDays, vatCode }, addresses }));
				}),
		);
	}
}
