import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { StaticAccessTokenProvider, Twinfield } from '@solvebeam/twinfield';
import { createTwinfieldMcpServer } from '../src/index.js';

export const organisation = { id: '0b6a5f6e-1111-2222-3333-444455556666', code: 'EXAMPLE' };

export function xmlResponse(xml: string): Response {
	return new Response(xml, { status: 200, headers: { 'Content-Type': 'text/xml; charset=utf-8' } });
}

/** An MCP client connected to a Twinfield MCP server whose `fetch` answers with the given responses in order. */
export async function connect(options: { responses?: Response[]; defaultOffice?: string } = {}) {
	const responses = [...(options.responses ?? [])];
	const requests: string[] = [];
	const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
		const request = new Request(input, init);
		requests.push(await request.text());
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
		defaultOffice: options.defaultOffice,
	});
	const client = new Client({ name: 'test', version: '1.0.0' });
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

	await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

	const call = async (name: string, args: Record<string, unknown> = {}): Promise<CallToolResult> =>
		(await client.callTool({ name, arguments: args })) as CallToolResult;

	return { client, call, requests };
}

/** The text of the first content block. */
export function text(result: CallToolResult): string {
	const [first] = result.content;

	return first?.type === 'text' ? first.text : '';
}

/** The ProcessXml request in a SOAP body, unescaped once. */
export function processXmlRequest(body: string | undefined): string {
	return (/<xmlRequest>(.*)<\/xmlRequest>/.exec(body ?? '')?.[1] ?? '')
		.replaceAll('&lt;', '<')
		.replaceAll('&gt;', '>')
		.replaceAll('&quot;', '"')
		.replaceAll('&amp;', '&');
}
