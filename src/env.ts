const str = (name: string, fallback = ''): string => process.env[name]?.trim() || fallback;

/**
 * Runtime configuration. On the Sprite nothing secret lives here: provider reads go
 * through the Sprites connector gateway, which injects credentials on Fly's side.
 * The `*_BASE_URL` / token overrides exist for local development only.
 */
export const env = {
  port: Number(str('PORT', '8080')),
  databasePath: str('DATABASE_PATH', './data/mcpizza.sqlite'),
  /** Public origin shown to people who want to connect their own MCP client. */
  publicUrl: str('PUBLIC_URL'),
  gatewayListUrl: str('SPRITES_GATEWAY_LIST_URL', 'https://api.sprites.dev/v1/gateway/list'),

  sentry: {
    org: str('SENTRY_ORG', 'scooper'),
    project: str('SENTRY_PROJECT', 'mcpizza-demo'),
    projectId: str('SENTRY_PROJECT_ID'),
    webUrl: str('SENTRY_WEB_URL', 'https://scooper.sentry.io'),
    baseUrl: str('SENTRY_BASE_URL'),
    token: str('SENTRY_AUTH_TOKEN'),
    seedDsn: str('SENTRY_SEED_DSN'),
  },

  github: {
    repo: str('GITHUB_REPO', 'scttcper/mcpizza-demo-app'),
    login: str('GITHUB_LOGIN', 'scttcper'),
    baseUrl: str('GITHUB_BASE_URL'),
    token: str('GITHUB_TOKEN'),
  },

  llm: {
    baseUrl: str('LLM_BASE_URL'),
    apiKey: str('LLM_API_KEY'),
    chatModel: str('CHAT_MODEL', 'anthropic/claude-haiku-5.5'),
    plannerModel: str('PLANNER_MODEL', 'anthropic/claude-sonnet-5.5'),
  },

  limits: {
    messagesPerWorkspacePerDay: Number(str('LIMIT_WORKSPACE_DAILY', '80')),
    messagesPerDay: Number(str('LIMIT_GLOBAL_DAILY', '3000')),
    investigationsPerUserPerDay: Number(str('LIMIT_INVESTIGATIONS_USER_DAILY', '60')),
    investigationsPerDay: Number(str('LIMIT_INVESTIGATIONS_DAILY', '2000')),
    toolCallsPerUserPerMinute: Number(str('LIMIT_TOOL_CALLS_USER_MINUTE', '30')),
    workspacesPerAddressPerHour: Number(str('LIMIT_WORKSPACES_ADDRESS_HOURLY', '30')),
    workspacesPerDay: Number(str('LIMIT_WORKSPACES_DAILY', '3000')),
    modelCallsPerDay: Number(str('LIMIT_MODEL_CALLS_DAILY', '8000')),
    concurrentChats: Number(str('LIMIT_CONCURRENT_CHATS', '12')),
  },
} as const;
