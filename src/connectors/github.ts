import { env } from '../env.ts';
import type { Row } from '../workflow/schema.ts';
import { requestJson, resolveEndpoint, type Endpoint } from './gateway.ts';

const MAX_PRS = 20;

const github = (): Promise<Endpoint> =>
  resolveEndpoint({
    providers: ['github'],
    hint: 'github',
    local: { provider: 'github', baseUrl: env.github.baseUrl, token: env.github.token },
  });

export async function githubVia(): Promise<string> {
  return (await github()).via;
}

interface PullRequest {
  number: number;
  title: string;
  html_url: string;
  user: { login: string } | null;
}

interface PullRequestFile {
  filename: string;
}

const headers = { 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'personal-mcpizza' };

/** One row per file changed in each matching pull request of the demo repository. */
export async function githubPrFiles(read: { author: 'me' | 'any'; state: 'open' | 'closed' | 'all' }): Promise<Row[]> {
  const endpoint = await github();
  const { body: pulls } = await requestJson<PullRequest[]>(endpoint, `/repos/${env.github.repo}/pulls`, {
    query: new URLSearchParams({ state: read.state, per_page: '50', sort: 'updated', direction: 'desc' }),
    headers,
  });

  const mine = pulls
    .filter((pr) => read.author === 'any' || pr.user?.login.toLowerCase() === env.github.login.toLowerCase())
    .slice(0, MAX_PRS);

  const perPr = await Promise.all(
    mine.map(async (pr) => {
      const { body: files } = await requestJson<PullRequestFile[]>(
        endpoint,
        `/repos/${env.github.repo}/pulls/${pr.number}/files`,
        { query: new URLSearchParams({ per_page: '100' }), headers },
      );
      return files.map(
        (file): Row => ({
          pr_number: pr.number,
          pr_title: pr.title,
          pr_url: pr.html_url,
          pr_author: pr.user?.login ?? null,
          filename: file.filename,
        }),
      );
    }),
  );
  return perPr.flat();
}
