import type { Twinfield } from '@solvebeam/twinfield';
import { z } from 'zod';

/** What the tools share: the Twinfield client and the office to use when a call names none. */
export interface ToolContext {
	readonly twinfield: Twinfield;
	readonly defaultOffice: string | undefined;
}

export const officeParameter = z
	.string()
	.min(1)
	.optional()
	.describe(
		'The office (company, administration) code, e.g. `1000`. Use list-offices to find the codes. Optional when the server has a default office.',
	);

/** A client for the office of the call, else the default office. */
export function companyClient(context: ToolContext, office: string | undefined): Twinfield {
	const code = office ?? context.defaultOffice;

	if (code === undefined) {
		throw new Error('No office given and the server has no default office. Call list-offices and pass `office`.');
	}

	return context.twinfield.company(code);
}
