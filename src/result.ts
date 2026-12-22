import type { CallToolResult } from '@modelcontextprotocol/server';
import { PayAndCollectError, ProcessXmlError } from '@solvebeam/twinfield';

/** A tool result with a value as JSON text, and the same value as structured content when it is an object. */
export function jsonResult(value: unknown): CallToolResult {
	const result: CallToolResult = { content: [{ type: 'text', text: JSON.stringify(value, null, '\t') }] };

	if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
		result.structuredContent = value as Record<string, unknown>;
	}

	return result;
}

/** A tool result with text, e.g. XML of Twinfield. */
export function textResult(text: string): CallToolResult {
	return { content: [{ type: 'text', text }] };
}

/**
 * A tool error. The message of Twinfield is passed on unchanged, so the model can correct the call: Twinfield
 * often says what is wrong, e.g. which code format an office uses. For ProcessXml, the response XML with the
 * messages per element is included too.
 */
export function errorResult(error: unknown): CallToolResult {
	const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
	const content: CallToolResult['content'] = [{ type: 'text', text: message }];

	if (error instanceof ProcessXmlError) {
		const messages = error.result.messages();

		if (messages.length > 0) {
			content.push({
				type: 'text',
				text: messages.map(({ type, path, text }) => `${type} at ${path}: ${text}`).join('\n'),
			});
		}

		if (messages.length > 0 && messages.every(({ type }) => type === 'warning')) {
			content.push({
				type: 'text',
				text: 'Twinfield did not save it because of these warnings. Show them to the user. When this tool has `ignoreWarnings` and the user agrees, call again with `ignoreWarnings: true`; otherwise the cause has to be fixed first.',
			});
		}

		content.push({ type: 'text', text: error.result.xml });
	}

	if (error instanceof PayAndCollectError && error.messages.length > 1) {
		content.push({ type: 'text', text: error.messages.map(({ type, text }) => `${type}: ${text}`).join('\n') });
	}

	return { isError: true, content };
}

/** Runs a tool and turns a thrown error into a tool error, so the model sees what went wrong. */
export async function run(tool: () => Promise<CallToolResult>): Promise<CallToolResult> {
	try {
		return await tool();
	} catch (error) {
		return errorResult(error);
	}
}
