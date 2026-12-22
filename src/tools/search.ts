import type { CodeNameSearch } from '@solvebeam/twinfield';
import { z } from 'zod';

/** The input of a Finder search by code and name, for the `search-…` tools. */
export const searchFields = {
	pattern: z
		.string()
		.min(1)
		.default('*')
		.describe('Code or name pattern: `*` matches any characters, `?` one character, e.g. `P*` or `*website*`.'),
	field: z.enum(['codeAndName', 'code', 'name']).default('codeAndName').describe('Where the pattern must match.'),
	limit: z.number().int().min(1).max(500).default(100).describe('The most results to return.'),
	offset: z.number().int().min(0).default(0).describe('Results to skip, to get the next page.'),
};

export interface SearchValues {
	readonly field: 'codeAndName' | 'code' | 'name';
	readonly limit: number;
	readonly offset: number;
}

/** One page of a search, with the total number of matches; the company each item repeats is left out. */
export async function searchPage<T extends { readonly code: string; readonly name: string }>(
	search: CodeNameSearch<T>,
	{ field, limit, offset }: SearchValues,
): Promise<{ totalRows: number; items: { code: string; name: string }[] }> {
	const matched = field === 'code' ? search.inCode() : field === 'name' ? search.inName() : search.inCodeAndName();
	const page = await matched.limit(limit).offset(offset).get();

	return { totalRows: page.totalRows, items: page.items.map(({ code, name }) => ({ code, name })) };
}
