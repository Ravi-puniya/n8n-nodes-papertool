import type {
	IDataObject,
	IExecuteFunctions,
	IHttpRequestMethods,
	IHttpRequestOptions,
	ILoadOptionsFunctions,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeOperationError } from 'n8n-workflow';

type Context = IExecuteFunctions | ILoadOptionsFunctions;

/** Fixed: the account key is only ever sent here. */
export const API_URL = 'https://api.papertool.in';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (value: string): boolean => UUID.test(value);

/**
 * A PDF link is only followed when it is an https link to PaperTool's file storage
 * (Supabase storage or a papertool.in host). Anything else is refused, so the node
 * can never be pointed at internal addresses.
 */
export function isTrustedPdfUrl(value: string): boolean {
	try {
		const url = new URL(value);
		const host = url.hostname.toLowerCase();
		return url.protocol === 'https:' && !url.username && !url.password && (host.endsWith('.supabase.co') || host === 'papertool.in' || host.endsWith('.papertool.in'));
	} catch {
		return false;
	}
}

export interface PaperToolResponse {
	statusCode: number;
	body: IDataObject;
}

/**
 * A call to the PaperTool API with the account key (added by the credential).
 * Returns the status code too: /pdf/sync answers 200 (done) or 202 (queued).
 * API errors become NodeApiError with PaperTool's own message.
 */
export async function paperToolRequest(
	ctx: Context,
	method: IHttpRequestMethods,
	path: string,
	body?: IDataObject,
): Promise<PaperToolResponse> {
	const options: IHttpRequestOptions = {
		method,
		url: `${API_URL}${path}`,
		json: true,
		returnFullResponse: true,
		ignoreHttpStatusErrors: true,
		...(body ? { body } : {}),
	};
	const response = (await ctx.helpers.httpRequestWithAuthentication.call(ctx, 'paperToolApi', options)) as {
		statusCode: number;
		body: unknown;
	};
	const data = (response.body && typeof response.body === 'object' ? response.body : {}) as IDataObject;
	if (response.statusCode >= 400) {
		const error = (data.error ?? {}) as IDataObject;
		const message = typeof error.message === 'string' ? error.message : `PaperTool returned HTTP ${response.statusCode}`;
		throw new NodeApiError(ctx.getNode(), data as JsonObject, {
			message,
			description: typeof error.code === 'string' ? `Error code: ${error.code}` : undefined,
			httpCode: String(response.statusCode),
		});
	}
	return { statusCode: response.statusCode, body: data };
}

/** Downloads a finished PDF from its signed link (no API key: the link is the permission). */
export async function downloadPdf(ctx: IExecuteFunctions, signedUrl: string): Promise<Buffer> {
	if (!isTrustedPdfUrl(signedUrl)) {
		throw new NodeOperationError(ctx.getNode(), 'PaperTool returned an unexpected PDF link, so it was not downloaded.');
	}
	const data = (await ctx.helpers.httpRequest({ method: 'GET', url: signedUrl, encoding: 'arraybuffer', json: false })) as ArrayBuffer | Buffer;
	return Buffer.isBuffer(data) ? data : Buffer.from(data);
}
