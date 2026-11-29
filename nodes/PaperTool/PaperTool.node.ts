import type {
	FieldType,
	IDataObject,
	IExecuteFunctions,
	ILoadOptionsFunctions,
	INodeExecutionData,
	INodePropertyOptions,
	INodeType,
	INodeTypeDescription,
	ResourceMapperField,
	ResourceMapperFields,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError, sleep } from 'n8n-workflow';
import { downloadPdf, isUuid, paperToolRequest } from './GenericFunctions';

interface ApiTemplate {
	id: string;
	name: string;
	kind: 'own' | 'catalog';
	languages: string[];
}

interface ApiField {
	key: string;
	label: string;
	type: string;
	required: boolean;
	columns?: string[];
	maxRows?: number;
}

/** PaperTool field type → n8n input type. Tables are arrays of row objects. */
const FIELD_TYPES: Record<string, FieldType> = {
	number: 'number',
	table: 'array',
};

const POLL_INTERVAL_MS = 2000;

/** Values the user left empty are dropped, so PaperTool applies the field's default. */
function cleanBody(values: IDataObject, tableKeys: Set<string>): IDataObject {
	const body: IDataObject = {};
	for (const [key, value] of Object.entries(values)) {
		if (value === undefined || value === null || value === '') continue;
		if (tableKeys.has(key) && typeof value === 'string') {
			try {
				body[key] = JSON.parse(value);
				continue;
			} catch {
				// Leave it as text: PaperTool explains what a table field needs.
			}
		}
		body[key] = value as IDataObject[keyof IDataObject];
	}
	return body;
}

function safeFileName(name: string): string {
	// No path separators, characters Windows forbids, or control characters.
	const visible = Array.from(name, (ch) => (ch.charCodeAt(0) < 32 ? '-' : ch)).join('');
	const cleaned = visible.replace(/[\\/:*?"<>|]+/g, '-').trim() || 'document';
	return cleaned.toLowerCase().endsWith('.pdf') ? cleaned : `${cleaned}.pdf`;
}

/** One output item for both operations: the job details, plus the PDF file when it is ready. */
async function toOutput(ctx: IExecuteFunctions, body: IDataObject, options: IDataObject, itemIndex: number): Promise<INodeExecutionData> {
	const json: IDataObject = {
		jobId: body.jobId ?? null,
		status: body.status ?? null,
		pdfUrl: body.signedUrl ?? null,
		expiresIn: body.expiresIn ?? null,
		language: body.language ?? null,
		version: body.version ?? null,
		pdfSizeBytes: body.pdfSizeBytes ?? null,
		error: body.status === 'failed' ? (body.error ?? 'PDF generation failed') : null,
	};
	const item: INodeExecutionData = { json, pairedItem: { item: itemIndex } };
	if (body.status === 'completed' && typeof body.signedUrl === 'string' && options.download !== false) {
		const file = await downloadPdf(ctx, body.signedUrl);
		const field = typeof options.binaryPropertyName === 'string' && options.binaryPropertyName.trim() ? options.binaryPropertyName.trim() : 'data';
		const name = safeFileName(typeof options.fileName === 'string' ? options.fileName : 'document.pdf');
		item.binary = { [field]: await ctx.helpers.prepareBinaryData(file, name, 'application/pdf') };
	}
	return item;
}

export class PaperTool implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'PaperTool',
		name: 'paperTool',
		icon: { light: 'file:papertool.svg', dark: 'file:papertool.dark.svg' },
		group: ['output'],
		version: 1,
		subtitle: '={{$parameter["operation"] === "getStatus" ? "Get PDF status" : "Generate PDF"}}',
		description: 'Generate PDFs from your PaperTool templates',
		defaults: { name: 'PaperTool' },
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: 'paperToolApi', required: true }],
		properties: [
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				options: [
					{ name: 'Generate PDF', value: 'generate', action: 'Generate a PDF', description: 'Fill a template with data and get the PDF' },
					{ name: 'Get PDF Status', value: 'getStatus', action: 'Get the status of a PDF', description: 'Check a queued PDF and get it when it is ready' },
				],
				default: 'generate',
			},

			// ── Generate PDF ──
			{
				displayName: 'Template Name or ID',
				name: 'templateId',
				type: 'options',
				typeOptions: { loadOptionsMethod: 'getTemplates' },
				required: true,
				default: '',
				description: 'The template to fill. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
				displayOptions: { show: { operation: ['generate'] } },
			},
			{
				displayName: 'Language Name or ID',
				name: 'language',
				type: 'options',
				typeOptions: { loadOptionsMethod: 'getLanguages', loadOptionsDependsOn: ['templateId'] },
				default: '',
				description: 'Which translation to use. Empty uses the template\'s original language. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
				displayOptions: { show: { operation: ['generate'] } },
			},
			{
				displayName: 'Fields',
				name: 'fields',
				type: 'resourceMapper',
				noDataExpression: true,
				default: { mappingMode: 'defineBelow', value: null },
				required: true,
				typeOptions: {
					loadOptionsDependsOn: ['templateId', 'language'],
					resourceMapper: {
						resourceMapperMethod: 'getFields',
						mode: 'add',
						fieldWords: { singular: 'field', plural: 'fields' },
						addAllFields: true,
						multiKeyMatch: false,
						supportAutoMap: true,
					},
				},
				displayOptions: { show: { operation: ['generate'] } },
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: { show: { operation: ['generate'] } },
				options: [
					{
						displayName: 'Download PDF',
						name: 'download',
						type: 'boolean',
						default: true,
						description: 'Whether to attach the PDF file to the output (as binary data). Off returns only the link, valid for 1 hour.',
					},
					{
						displayName: 'File Name',
						name: 'fileName',
						type: 'string',
						default: 'document.pdf',
						description: 'Name of the attached PDF file',
					},
					{
						displayName: 'Max Wait (Seconds)',
						name: 'maxWait',
						type: 'number',
						typeOptions: { minValue: 10, maxValue: 600 },
						default: 120,
						description: 'How long to wait for a queued PDF before giving up',
					},
					{
						displayName: 'Put Output File in Field',
						name: 'binaryPropertyName',
						type: 'string',
						default: 'data',
						description: 'Name of the binary field that holds the PDF',
					},
					{
						displayName: 'Wait for PDF',
						name: 'wait',
						type: 'boolean',
						default: true,
						description: 'Whether to wait until the PDF is ready. Off queues it and returns a job ID for "Get PDF Status".',
					},
				],
			},

			// ── Get PDF Status ──
			{
				displayName: 'Job ID',
				name: 'jobId',
				type: 'string',
				required: true,
				default: '',
				description: 'The job ID returned by "Generate PDF"',
				displayOptions: { show: { operation: ['getStatus'] } },
			},
			{
				displayName: 'Options',
				name: 'statusOptions',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: { show: { operation: ['getStatus'] } },
				options: [
					{
						displayName: 'Download PDF',
						name: 'download',
						type: 'boolean',
						default: true,
						description: 'Whether to attach the PDF file when it is ready',
					},
					{
						displayName: 'File Name',
						name: 'fileName',
						type: 'string',
						default: 'document.pdf',
						description: 'Name of the attached PDF file',
					},
					{
						displayName: 'Put Output File in Field',
						name: 'binaryPropertyName',
						type: 'string',
						default: 'data',
						description: 'Name of the binary field that holds the PDF',
					},
				],
			},
		],
	};

	methods = {
		loadOptions: {
			async getTemplates(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
				const { body } = await paperToolRequest(this, 'GET', '/v1/templates');
				const templates = (Array.isArray(body.templates) ? body.templates : []) as unknown as ApiTemplate[];
				return templates.map((t) => ({
					name: t.kind === 'catalog' ? `${t.name} (catalog)` : t.name,
					value: t.id,
				}));
			},

			async getLanguages(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
				const templateId = this.getCurrentNodeParameter('templateId') as string;
				const original: INodePropertyOptions = { name: 'Original Language', value: '' };
				if (!templateId) return [original];
				const { body } = await paperToolRequest(this, 'GET', '/v1/templates');
				const template = ((Array.isArray(body.templates) ? body.templates : []) as unknown as ApiTemplate[]).find((t) => t.id === templateId);
				const languages = template?.languages ?? [];
				return [original, ...languages.slice(1).map((code) => ({ name: code.toUpperCase(), value: code }))];
			},
		},

		resourceMapping: {
			async getFields(this: ILoadOptionsFunctions): Promise<ResourceMapperFields> {
				const templateId = this.getCurrentNodeParameter('templateId') as string;
				if (!templateId) return { fields: [] };
				const language = (this.getCurrentNodeParameter('language') as string) || '';
				const query = language ? `?language=${encodeURIComponent(language)}` : '';
				const { body } = await paperToolRequest(this, 'GET', `/v1/templates/${encodeURIComponent(templateId)}/fields${query}`);
				const fields = (Array.isArray(body.fields) ? body.fields : []) as unknown as ApiField[];
				return {
					fields: fields.map((field): ResourceMapperField => {
						const table = field.type === 'table';
						const columns = table && field.columns?.length ? ` (rows with: ${field.columns.join(', ')})` : '';
						return {
							id: field.key,
							displayName: `${field.label}${columns}`,
							required: field.required,
							defaultMatch: false,
							canBeUsedToMatch: false,
							display: true,
							type: FIELD_TYPES[field.type] ?? 'string',
						};
					}),
				};
			},
		},
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const results: INodeExecutionData[] = [];

		for (let i = 0; i < items.length; i++) {
			try {
				const operation = this.getNodeParameter('operation', i) as string;

				if (operation === 'getStatus') {
					const jobId = String(this.getNodeParameter('jobId', i) ?? '').trim();
					if (!isUuid(jobId)) {
						throw new NodeOperationError(this.getNode(), 'Job ID must be the ID returned by "Generate PDF".', { itemIndex: i });
					}
					const options = this.getNodeParameter('statusOptions', i, {}) as IDataObject;
					const { body } = await paperToolRequest(this, 'GET', `/pdf/status/${encodeURIComponent(jobId)}`);
					results.push(await toOutput(this, body, options, i));
					continue;
				}

				const templateId = this.getNodeParameter('templateId', i) as string;
				const language = (this.getNodeParameter('language', i, '') as string) || '';
				const options = this.getNodeParameter('options', i, {}) as IDataObject;
				const mapper = this.getNodeParameter('fields', i) as {
					mappingMode?: string;
					value?: IDataObject | null;
					schema?: Array<{ id: string; type?: string; removed?: boolean }>;
				};
				const schema = (mapper.schema ?? []).filter((f) => !f.removed);
				const tableKeys = new Set(schema.filter((f) => f.type === 'array').map((f) => f.id));

				// "Map automatically": take each field from the incoming item by the same name.
				let values: IDataObject = mapper.value ?? {};
				if (mapper.mappingMode === 'autoMapInputData') {
					values = {};
					for (const field of schema) values[field.id] = items[i].json[field.id] as IDataObject[keyof IDataObject];
				}

				const payload = cleanBody(values, tableKeys);
				if (language) payload.language = language;

				const wait = options.wait !== false;
				const path = `/pdf/${wait ? 'sync' : 'async'}/${encodeURIComponent(templateId)}`;
				let { body } = await paperToolRequest(this, 'POST', path, payload);

				// Queued (async, or sync under load): poll until it is ready or time runs out.
				if (wait && body.status !== 'completed' && typeof body.jobId === 'string') {
					const deadline = Date.now() + Math.min(Math.max(Number(options.maxWait) || 120, 10), 600) * 1000;
					while (body.status !== 'completed' && body.status !== 'failed' && Date.now() < deadline) {
						await sleep(POLL_INTERVAL_MS);
						body = (await paperToolRequest(this, 'GET', `/pdf/status/${encodeURIComponent(body.jobId as string)}`)).body;
					}
					if (body.status !== 'completed' && body.status !== 'failed') {
						throw new NodeOperationError(this.getNode(), 'The PDF is still being made.', {
							itemIndex: i,
							description: `Job ${String(body.jobId)} is still queued. Raise "Max Wait", or use "Get PDF Status" later.`,
						});
					}
				}

				results.push(await toOutput(this, body, options, i));
			} catch (error) {
				if (this.continueOnFail()) {
					results.push({ json: { error: (error as Error).message }, pairedItem: { item: i } });
					continue;
				}
				// Keeps PaperTool's own message (NodeApiError from paperToolRequest) and adds the item.
				throw new NodeOperationError(this.getNode(), error as Error, {
					itemIndex: i,
					description: error instanceof NodeApiError ? (error.description ?? undefined) : undefined,
				});
			}
		}

		return [results];
	}
}
