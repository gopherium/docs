// @ts-check
import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';
import starlightLinksValidator from 'starlight-links-validator';
import starlightLlmsTxt from 'starlight-llms-txt';

// https://astro.build/config
export default defineConfig({
	site: 'https://docs.gopherium.org',
	integrations: [
		starlight({
			title: 'Gopherium',
			description:
				'Composable Go and React building blocks, extracted from shipping products.',
			social: [
				{ icon: 'github', label: 'GitHub', href: 'https://github.com/gopherium' },
			],
			editLink: {
				baseUrl: 'https://github.com/gopherium/docs/edit/main/',
			},
			plugins: [starlightLinksValidator({ sameSitePolicy: 'error' }), starlightLlmsTxt()],
			sidebar: [
				{
					label: 'Start here',
					items: [
						{ slug: 'start/what-is-gopherium' },
						{ slug: 'start/quickstart' },
					],
				},
				{
					label: 'Authentication',
					items: [
						{ slug: 'authentication/overview' },
						{ slug: 'authentication/users-and-passwords' },
						{ slug: 'authentication/sessions-over-http' },
						{ slug: 'authentication/user-administration' },
						{ slug: 'authentication/first-account' },
						{ slug: 'authentication/avatars' },
						{ slug: 'authentication/invites-and-resets' },
						{ slug: 'authentication/persistence' },
						{ slug: 'authentication/rate-limiting' },
						{ slug: 'authentication/react-integration' },
						{ slug: 'authentication/security-model' },
					],
				},
				{
					label: 'Authorization',
					items: [
						{ slug: 'authorization/overview' },
						{ slug: 'authorization/plugin-roles' },
					],
				},
				{
					label: 'Plugins',
					items: [
						{ slug: 'plugins/overview' },
						{ slug: 'plugins/host-lifecycle' },
						{ slug: 'plugins/wiring-and-manifests' },
						{ slug: 'plugins/settings' },
						{ slug: 'plugins/hooks' },
						{ slug: 'plugins/graphql-plugins' },
					],
				},
				{
					label: 'Command line',
					items: [
						{ slug: 'command-line/overview' },
						{ slug: 'command-line/writing-commands' },
						{ slug: 'command-line/serving' },
						{ slug: 'command-line/plugin-commands' },
						{ slug: 'command-line/account-commands' },
						{ slug: 'command-line/operator-conventions' },
						{ slug: 'command-line/testing' },
					],
				},
				{
					label: 'Admin UI',
					items: [
						{ slug: 'admin-ui/overview' },
						{ slug: 'admin-ui/framing-an-application' },
						{ slug: 'admin-ui/screens' },
						{ slug: 'admin-ui/lists' },
						{ slug: 'admin-ui/settings-form' },
						{ slug: 'admin-ui/loading-and-feedback' },
						{ slug: 'admin-ui/testing' },
						{ slug: 'admin-ui/build-and-versioning' },
						{
							label: 'Design System',
							collapsed: true,
							items: [{ autogenerate: { directory: 'admin-ui/design-system' } }],
						},
					],
				},
				{
					label: 'Translations',
					items: [
						{ slug: 'translations/overview' },
						{ slug: 'translations/runtime' },
						{ slug: 'translations/dates-and-numbers' },
						{ slug: 'translations/building' },
						{ slug: 'translations/health' },
						{ slug: 'translations/sync' },
					],
				},
				{
					label: 'Mail',
					items: [
						{ slug: 'mail/overview' },
						{ slug: 'mail/templates' },
						{ slug: 'mail/testing' },
					],
				},
				{
					label: 'Database',
					items: [
						{ slug: 'database/overview' },
						{ slug: 'database/sqlite' },
						{ slug: 'database/postgres' },
						{ slug: 'database/shares' },
					],
				},
				{
					label: 'Files',
					items: [{ slug: 'files/postgres' }, { slug: 'files/serving' }],
				},
				{
					label: 'Testing',
					items: [
						{ slug: 'testing/end-to-end' },
						{ slug: 'testing/coverage-harness' },
					],
				},
				{
					label: 'Deployment',
					items: [{ slug: 'deployment/operations' }],
				},
			],
		}),
	],
});
