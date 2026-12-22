#!/usr/bin/env node
/// <reference types="node" />
/**
 * The Twinfield MCP server over stdio, for Claude Desktop, Claude Code, Cursor and other local MCP clients.
 *
 * It logs in with `defaultCredentials()` of the Twinfield SDK: the profile of `npx -p @solvebeam/twinfield twf login` (no client ID of your
 * own needed), or `TWINFIELD_REFRESH_TOKEN` with a client ID and secret. `TWINFIELD_OFFICE` sets the default office,
 * `TWINFIELD_WRITE=1` turns on the write tools, and `TWINFIELD_TOOLSETS` limits the toolsets.
 */
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { Twinfield } from '@solvebeam/twinfield';
import { defaultCredentials } from '@solvebeam/twinfield/node';
import { createTwinfieldMcpServer, parseToolsets } from './server.js';

try {
	const twinfield = new Twinfield({ tokens: await defaultCredentials() });
	const server = createTwinfieldMcpServer({
		twinfield,
		defaultOffice: process.env.TWINFIELD_OFFICE,
		write: process.env.TWINFIELD_WRITE === '1',
		toolsets: parseToolsets(process.env.TWINFIELD_TOOLSETS),
	});

	await server.connect(new StdioServerTransport());
} catch (error) {
	// stdout is the MCP channel: messages go to stderr.
	console.error(error instanceof Error ? error.message : error);
	console.error('Log in to Twinfield with: npx -p @solvebeam/twinfield twf login');
	process.exit(1);
}
