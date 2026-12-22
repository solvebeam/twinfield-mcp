import type { ToolAnnotations } from '@modelcontextprotocol/server';

/** Only reads. The hints are all explicit: the ChatGPT plugin directory asks for every one of them. */
export const readOnly: ToolAnnotations = {
	readOnlyHint: true,
	destructiveHint: false,
	openWorldHint: true,
};
