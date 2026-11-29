import type { IAuthenticateGeneric, ICredentialTestRequest, ICredentialType, INodeProperties } from 'n8n-workflow';

/**
 * A PaperTool ACCOUNT key (ptk_…), created on the Developer page under
 * "Account API keys". One key works for every template the account can use.
 */
export class PaperToolApi implements ICredentialType {
	name = 'paperToolApi';

	displayName = 'PaperTool API';

	icon = { light: 'file:../nodes/PaperTool/papertool.svg', dark: 'file:../nodes/PaperTool/papertool.dark.svg' } as const;

	documentationUrl = 'https://papertool.in/docs/integrations/n8n';

	properties: INodeProperties[] = [
		{
			displayName: 'Account API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			required: true,
			default: '',
			placeholder: 'ptk_…',
			description: 'Create one in PaperTool: Developer → Account API keys. Template keys (kgz_…) do not work here.',
		},
	];
	// No editable base URL: the key is only ever sent to api.papertool.in, and the
	// node only follows PDF links PaperTool itself returned.

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Bearer {{$credentials.apiKey}}',
			},
		},
	};

	test: ICredentialTestRequest = {
		request: {
			baseURL: 'https://api.papertool.in',
			url: '/v1/me',
		},
	};
}
