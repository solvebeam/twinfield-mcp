import { z } from 'zod';

/** What the toolsets share. */

/** A code of a dimension, VAT code, rate, user or the like, in capitals. */
export const code = z.string().regex(/^[A-Z0-9_+-]{1,16}$/, 'Use 1-16 times A-Z, 0-9, _, - or +.');

/** A date with an optional time, in the local time of Twinfield, for the XML API. */
export const dateTime = z
	.string()
	.regex(/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2})?$/, 'Use yyyy-mm-dd or yyyy-mm-ddThh:mm:ss.');

/** A moment with a time zone, for the REST API. */
export const moment = z
	.string()
	.regex(
		/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/,
		'Use yyyy-mm-ddThh:mm:ss with Z or an offset, e.g. 2026-01-01T00:00:00Z.',
	);

/** A GUID of the REST API. Twinfield GUIDs are not always RFC 4122 variants, so not `z.uuid()`. */
export const guid = z.guid();

export const year = z.number().int().min(1000).max(9999);

/** The format of a REST file to export or import. */
export const fileType = z.enum(['csv', 'xlsx']).default('csv');

/** The value without `company` or `organisation`, which only repeat the office and organisation of the call. */
export function withoutCompany<T extends object>(value: T): Omit<T, 'company' | 'organisation'> {
	const {
		company: _company,
		organisation: _organisation,
		...rest
	} = value as T & {
		company?: unknown;
		organisation?: unknown;
	};

	return rest as Omit<T, 'company' | 'organisation'>;
}

/** The values without the ones that are left out. */
export function definedOnly<T extends object>(values: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
	return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined)) as {
		[K in keyof T]?: Exclude<T[K], undefined>;
	};
}

/** Text for in XML: `&`, `<` and `>` escaped. */
export function escapeXml(value: string): string {
	return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}
