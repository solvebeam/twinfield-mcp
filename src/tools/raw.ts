import type { McpServer } from '@modelcontextprotocol/server';
import {
	type CommandQueryFields,
	type CommandQueryValue,
	type JsonBody,
	jsonNumber,
	Nil,
	type Twinfield,
	type XmlNode,
} from '@solvebeam/twinfield';
import { z } from 'zod';
import { companyClient, officeParameter, type ToolContext } from '../context.js';
import { jsonResult, run, textResult } from '../result.js';
import { readOnly } from './annotations.js';
import { escapeXml } from './shared.js';
import { irreversible, irreversibleRules, writeRules } from './write.js';

const escapeHatch =
	'An escape hatch: only use it when no other tool does what the user asks. See https://developers.twinfield.com/documentation/api/';

/** A client for the office of the call, else the default office, else the organisation (no office). */
function client(context: ToolContext, office: string | undefined): Twinfield {
	return office === undefined && context.defaultOffice === undefined
		? context.twinfield
		: companyClient(context, office);
}

/** A field value as JSON: text, a whole number, a boolean, `{ "$nil": true }` or an object with its own fields. */
const commandQueryFields: z.ZodType<Record<string, unknown>> = z
	.record(z.string(), z.unknown())
	.describe(
		'The fields by name, in the order of the WSDL of the service (usually alphabetical): the service refuses another order. Values: text (dates as `yyyy-mm-ddThh:mm:ss`), whole numbers, booleans, objects with their own fields, `null` to leave a field out, or `{ "$nil": true }` for an explicitly empty field.',
	);

function toFields(fields: Record<string, unknown>): CommandQueryFields {
	return Object.fromEntries(Object.entries(fields).map(([name, value]) => [name, toValue(name, value)]));
}

function toValue(name: string, value: unknown): CommandQueryValue {
	if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
		return value;
	}

	if (typeof value === 'object' && !Array.isArray(value)) {
		const entries = Object.entries(value);

		if (entries.length === 1 && entries[0]?.[0] === '$nil' && entries[0][1] === true) {
			return Nil;
		}

		return toFields(value as Record<string, unknown>);
	}

	throw new TypeError(`Field ${name} must be text, a number, a boolean, null or an object.`);
}

const commandQueryInput = {
	office: officeParameter.describe(
		'The office (company) code the service works on, e.g. `1000`. Optional when the server has a default office.',
	),
	service: z
		.string()
		.regex(/^[A-Za-z]+$/, 'Use the service name, e.g. `PeriodService`.')
		.describe('The Command & Query web service, e.g. `PeriodService`, `BankStatementService`, `DocumentService`.'),
	type: z
		.string()
		.regex(/^[A-Za-z]+$/)
		.describe('The query or command type, e.g. `GetPeriods` or `ClosePeriod`.'),
	fields: commandQueryFields.optional(),
};

export function registerRawTools(server: McpServer, context: ToolContext, write: boolean): void {
	server.registerTool(
		'command-query',
		{
			title: 'Query a Command & Query web service',
			description: `Run a query on a Twinfield Command & Query web service (\`*.svc\`) and get the \`<Result>\` XML. Only reads. E.g. service \`PeriodService\`, type \`GetPeriods\`, fields \`{ "Year": 2026 }\`. ${escapeHatch}types/command-and-query-webservices`,
			inputSchema: z.object({
				...commandQueryInput,
				resultType: z
					.string()
					.regex(/^[A-Za-z]+$/)
					.optional()
					.describe('The expected `i:type` of the result; default the type plus `Result`, e.g. `GetPeriodsResult`.'),
			}),
			annotations: readOnly,
		},
		({ office, service, type, fields, resultType }) =>
			run(context, async (context) => {
				const result = await companyClient(context, office).query(
					service,
					{ type, fields: fields === undefined ? undefined : toFields(fields) },
					resultType ?? `${type}Result`,
				);

				return textResult(serializeXml(result.node));
			}),
	);

	const restDescription = `Send a request to the Twinfield REST API (\`{cluster}/Api…\`) and get the status and body. \`{organisationId}\` and \`{companyId}\` in the path become the GUIDs of the organisation and of the office of the call. Needs the REST API scopes of the login. ${escapeHatch}`;

	server.registerTool(
		'rest-request',
		{
			title: 'REST API request',
			description: write
				? `${restDescription}

GET only reads. POST, PUT, PATCH and DELETE change data: they can create, change, delete or make final whatever the endpoint does.

${irreversibleRules}

${writeRules}`
				: `${restDescription}

Only GET: the server is read-only, so other methods are not available.`,
			inputSchema: z.object({
				...restFields,
				method: z
					.enum((write ? ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] : ['GET']) as [string, ...string[]])
					.default('GET'),
			}),
			annotations: write ? irreversible : readOnly,
		},
		({ office, method, path, query, body }) =>
			run(context, async (context) => {
				if (method !== 'GET' && !write) {
					throw new Error('The server is read-only: only GET requests are allowed.');
				}

				const response = await client(context, office).rest(method, path, {
					query: query as Record<string, string | number | boolean | null> | undefined,
					body: body === undefined ? undefined : toJsonBody(body),
				});
				const type = response.headers.get('Content-Type') ?? '';
				const text = response.text();

				if (type.includes('json') && text !== '') {
					return jsonResult({ status: response.status, body: JSON.parse(text) as unknown });
				}

				return jsonResult({
					status: response.status,
					contentType: type,
					body:
						/^(text\/|application\/(xml|.*\+xml))/.test(type) || type === ''
							? text
							: `(${response.bytes().length} bytes of ${type})`,
				});
			}),
	);

	if (!write) {
		return;
	}

	server.registerTool(
		'process-xml',
		{
			title: 'ProcessXml request',
			description: `Send a request to the Twinfield XML web services (ProcessXml) and get the XML response as is. It can read, but also create, change, delete or make final anything the XML web services allow, e.g. \`<transaction destiny="final">\`. Use the \`read\` tool for reading. ${escapeHatch}types/xml-web-services/

Warnings of Twinfield make it refuse the request; they are only overridden in the XML itself, e.g. \`raisewarning="false"\` on a \`<transaction>\`: only after you showed the warnings to the user and they agreed.

The request names its own office, e.g. \`<office>1000</office>\`; the \`office\` parameter only sets the office of the session.

${irreversibleRules}

${writeRules}`,
			inputSchema: z.object({
				office: officeParameter,
				xml: z
					.string()
					.min(1)
					.describe('The XML request, e.g. `<dimension>…</dimension>` or `<transactions>…</transactions>`.'),
			}),
			annotations: irreversible,
		},
		({ office, xml }) =>
			run(context, async (context) => {
				const result = await client(context, office).processXml(xml);

				return textResult(result.xml);
			}),
	);

	server.registerTool(
		'command-process',
		{
			title: 'Send a command to a Command & Query web service',
			description: `Send a command to a Twinfield Command & Query web service (\`*.svc\`), e.g. service \`PeriodService\`, type \`ClosePeriod\`, fields \`{ "PeriodNumber": 1, "Year": 2026 }\`. Commands change data and return nothing. ${escapeHatch}types/command-and-query-webservices

${irreversibleRules}

${writeRules}`,
			inputSchema: z.object(commandQueryInput),
			annotations: irreversible,
		},
		({ office, service, type, fields }) =>
			run(context, async (context) => {
				await companyClient(context, office).process(service, {
					type,
					fields: fields === undefined ? undefined : toFields(fields),
				});

				return jsonResult({ service, type, done: true });
			}),
	);
}

const restFields = {
	office: officeParameter.describe(
		'The office whose GUID replaces `{companyId}`. Optional when the server has a default office or the path has no `{companyId}`.',
	),
	path: z
		.string()
		.regex(/^\//, 'Start the path with /.')
		.describe('The path after `/Api`, e.g. `/organisations/{organisationId}/companies/{companyId}/budgeting/budgets`.'),
	query: z
		.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))
		.optional()
		.describe('Query parameters, e.g. `{ "limit": 10 }`.'),
	body: z
		.union([z.record(z.string(), z.unknown()), z.array(z.unknown())])
		.optional()
		.describe(
			'The JSON body. Decimals (amounts, percentages) as `{ "$number": "1000.10" }`, so they keep their digits; whole numbers as numbers.',
		),
};

/** The body with `{ "$number": "…" }` as exact JSON numbers. */
function toJsonBody(value: Record<string, unknown> | unknown[]): JsonBody {
	return toJsonValue(value) as JsonBody;
}

function toJsonValue(value: unknown): unknown {
	if (Array.isArray(value)) {
		return value.map(toJsonValue);
	}

	if (typeof value === 'object' && value !== null) {
		const entries = Object.entries(value);

		if (entries.length === 1 && entries[0]?.[0] === '$number' && typeof entries[0][1] === 'string') {
			return jsonNumber(entries[0][1]);
		}

		return Object.fromEntries(entries.map(([key, item]) => [key, toJsonValue(item)]));
	}

	return value;
}

function serializeXml(node: XmlNode): string {
	const attributes = Object.entries(node.attributes)
		.map(([name, value]) => ` ${name}="${escapeXml(value).replaceAll('"', '&quot;')}"`)
		.join('');

	if (node.children.length === 0) {
		return `<${node.name}${attributes}/>`;
	}

	const content = node.children
		.map((child) => (typeof child === 'string' ? escapeXml(child) : serializeXml(child)))
		.join('');

	return `<${node.name}${attributes}>${content}</${node.name}>`;
}
