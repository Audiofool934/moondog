// The page an invite link opens in a browser: https://<gateway>/invite/<code>. It hands the code to
// the app through moondog://invite/<code>, and shows the code to copy and a download link for a
// listener who has no Moondog yet. It does not look the code up, so it tells no one whether a code
// is real; the app checks it.

const SITE = "https://moondog.audiofool.ai";

// The code has passed INVITE_PATTERN, so it holds only md- and lowercase letters and digits.
export const invitePage = (code) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Your Moondog invite code</title>
<style>
:root { --bg: #fbfbfa; --fg: #1d1d1b; --muted: #77756f; --line: #e7e5df; --field: #f2f1ed; --hover: #efeee9; color-scheme: light; }
@media (prefers-color-scheme: dark) {
  :root { --bg: #161615; --fg: #ecebe6; --muted: #9a988f; --line: #2a2a28; --field: #21211f; --hover: #262624; color-scheme: dark; }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; -webkit-font-smoothing: antialiased; }
main { max-width: 420px; margin: 18vh auto 0; padding: 0 24px 64px; display: grid; gap: 18px; }
h1 { font-size: 22px; font-weight: 600; margin: 0; letter-spacing: -0.01em; }
p { margin: 0; color: var(--muted); }
ol { margin: 0; padding-left: 1.3em; display: grid; gap: 8px; }
.aside { font-size: 13px; }
.code { display: flex; gap: 8px; align-items: center; padding: 10px 12px; background: var(--field); border-radius: 8px; }
.code code { flex: 1; font: 14px ui-monospace, SFMono-Regular, Menlo, monospace; overflow-wrap: anywhere; }
a.button, button { font: inherit; color: inherit; text-decoration: none; text-align: center; background: none; border: 1px solid var(--line); border-radius: 6px; padding: 7px 14px; cursor: pointer; white-space: nowrap; }
a.button:hover, button:hover { background: var(--hover); }
a.primary { background: var(--fg); color: var(--bg); border-color: var(--fg); padding: 10px 14px; }
a.primary:hover { background: var(--fg); opacity: 0.88; }
a { color: inherit; }
</style>
</head>
<body>
<main>
  <h1 data-text="title">You have an invite code for Moondog</h1>
  <p data-text="lead">With this code, Moondog can talk with you using its own model. You don't need a key of your own.</p>
  <div class="code"><code>${code}</code><button type="button" id="copy" data-text="copy">Copy code</button></div>
  <ol>
    <li><span data-text="step1">Install Moondog, if you don't have it yet:</span> <a href="${SITE}" target="_blank" rel="noopener" data-text="download">download it</a><span data-text="end">.</span></li>
    <li data-text="step2">Once it is installed, come back to this page and press Open in Moondog below. Moondog fills the code in for you.</li>
  </ol>
  <a class="button primary" href="moondog://invite/${code}" data-text="open">Open in Moondog</a>
  <p class="aside" data-text="aside">You can also paste the code when Moondog asks which model to use, and choose Moondog. Keep this link until the code is in.</p>
</main>
<script>
const zh = {
  title: "你有一个 Moondog 邀请码",
  lead: "有了这个邀请码，Moondog 可以用它自己的模型和你对话，你不需要自己的密钥。",
  copy: "复制邀请码",
  copied: "已复制",
  step1: "如果还没有 Moondog，先安装：",
  download: "下载 Moondog",
  end: "。",
  step2: "装好后回到这个页面，点下面的按钮，在 Moondog 中打开邀请码。Moondog 会自动填好它。",
  open: "在 Moondog 中打开",
  aside: "你也可以在 Moondog 询问使用哪个模型时选择 Moondog，再粘贴邀请码。在邀请码填好之前，请保留这个链接。",
};
const text = /^zh/i.test(navigator.language) ? zh : null;
if (text) {
  document.documentElement.lang = "zh";
  document.title = "Moondog 邀请码";
  for (const node of document.querySelectorAll("[data-text]")) node.textContent = text[node.dataset.text];
}
const copy = document.getElementById("copy");
copy.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(${JSON.stringify(code)});
    copy.textContent = text ? text.copied : "Copied";
  } catch {}
});
</script>
</body>
</html>
`;
