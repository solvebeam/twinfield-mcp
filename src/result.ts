import type { CallToolResult } from '@modelcontextprotocol/server';
import { PayAndCollectError, ProcessXmlError, type ProcessXmlMessage } from '@solvebeam/twinfield';
import type { ToolContext } from './context.js';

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

/**
 * Runs a tool with a context of its own, and turns a thrown error into a tool error, so the model sees what went
 * wrong. The Twinfield client of that context collects the warnings of what Twinfield saved, e.g. that a date is in
 * another period, and they are added to the result: the SDK returns what was saved without them. Each call has its
 * own client, so the warnings of calls that run at the same time do not mix.
 */
export async function run(
	context: ToolContext,
	tool: (context: ToolContext) => Promise<CallToolResult>,
): Promise<CallToolResult> {
	const warnings: ProcessXmlMessage[] = [];
	const callContext: ToolContext = {
		...context,
		twinfield: context.twinfield.withWarningHandler((messages) => warnings.push(...messages)),
	};
	let result: CallToolResult;

	try {
		result = await tool(callContext);
	} catch (error) {
		return errorResult(error);
	}

	if (warnings.length === 0) {
		return result;
	}

	return {
		...result,
		content: [
			...result.content,
			{
				type: 'text',
				text: `Twinfield did this, but warned:\n${warnings.map(({ path, text }) => `warning at ${path}: ${text}`).join('\n')}\nTell the user.`,
			},
		],
	};
}
