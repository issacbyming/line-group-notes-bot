/**
 * github.ts — 觸發 GitHub Actions 的工具函式
 *
 * 當群組裡有人 @機器人，我們不想在 Worker 裡直接呼叫 Claude API 整理訊息
 * （Worker 執行時間短、不適合跑複雜任務），所以改成：
 * 呼叫 GitHub 的 `repository_dispatch` API，去「戳」一下我們預先寫好的
 * GitHub Actions workflow（.github/workflows/summarize.yml），
 * 讓真正的整理工作在 GitHub Actions 裡跑。
 *
 * 官方文件：https://docs.github.com/en/rest/repos/repos#create-a-repository-dispatch-event
 */

export interface TriggerDispatchOptions {
  owner: string;
  repo: string;
  token: string;
  eventType: string; // 對應 workflow 裡 `on.repository_dispatch.types`
  clientPayload?: Record<string, unknown>;
}

export async function triggerRepositoryDispatch(
  options: TriggerDispatchOptions
): Promise<Response> {
  const { owner, repo, token, eventType, clientPayload } = options;

  const url = `https://api.github.com/repos/${owner}/${repo}/dispatches`;

  return fetch(url, {
    method: "POST",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      // GitHub API 要求帶 User-Agent，隨便給一個名稱即可
      "User-Agent": "line-congee-party-bot-worker",
    },
    body: JSON.stringify({
      event_type: eventType,
      client_payload: clientPayload ?? {},
    }),
  });
}
