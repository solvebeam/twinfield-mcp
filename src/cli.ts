#!/usr/bin/env node
/// <reference types="node" />
/**
 * The Twinfield MCP server over stdio, for Claude Desktop, Claude Code, Cursor and other local MCP clients.
 *
 * It logs in with `defaultCredentials()` of the Twinfield SDK: the profile of `npx twf login` (no client ID of your
 * own needed), or `TWINFIELD_REFRESH_TOKEN` with a client ID and secret. `TWINFIELD_OFFICE` sets the default office.
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { Twinfield } from '@solvebeam/twinfield';
import { defaultCredentials } from '@solvebeam/twinfield/node';
import { createTwinfieldMcpServer } from './server.js';

try {
	const twinfield = new Twinfield({ tokens: await defaultCredentials() });
	const server = createTwinfieldMcpServer({ twinfield, defaultOffice: process.env.TWINFIELD_OFFICE });

	await server.connect(new StdioServerTransport());
} catch (error) {
	// stdout is the MCP channel: messages go to stderr.
	console.error(error instanceof Error ? error.message : error);
	console.error('Log in to Twinfield with: npx twf login');
	process.exit(1);
}
