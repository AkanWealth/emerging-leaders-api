const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function layout(body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Delete your account · Emerging Leaders</title>
<style>
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 20px;
         font: 16px/1.5 system-ui, sans-serif; background: Canvas; color: CanvasText; }
  main { width: 100%; max-width: 400px; }
  h1 { font-size: 1.4rem; margin: 0 0 12px; }
  label { display: block; margin: 16px 0 6px; font-weight: 600; }
  input, button { width: 100%; padding: 12px; border-radius: 8px; font: inherit; }
  input { border: 1px solid GrayText; }
  button { margin-top: 20px; border: 0; background: #b42318; color: #fff; font-weight: 600; cursor: pointer; }
  .error { color: #d92d20; }
</style>
</head>
<body><main>${body}</main></body>
</html>`;
}

const hidden = (name: string, value: string) =>
  `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`;

export function emailPage(id: string, error = ''): string {
  return layout(`
<h1>Delete your account</h1>
<p>Your account will be disabled as soon as you confirm, and permanently deleted
with all its data 3 days later.</p>
${error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : ''}
<form method="post" action="/delete-account">
  ${hidden('id', id)}
  <label for="email">Account email</label>
  <input id="email" name="email" type="email" autocomplete="email" required>
  <button type="submit">Send me a code</button>
</form>`);
}

export function codePage(id: string, email: string, error = ''): string {
  return layout(`
<h1>Enter your code</h1>
<p>If ${escapeHtml(email)} matches this account, we've emailed it a 6-digit code.
It expires in 15 minutes.</p>
${error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : ''}
<form method="post" action="/delete-account/confirm">
  ${hidden('id', id)}
  ${hidden('email', email)}
  <label for="code">Code</label>
  <input id="code" name="code" inputmode="numeric" autocomplete="one-time-code"
         pattern="[0-9]{6}" maxlength="6" required>
  <button type="submit">Disable and delete my account</button>
</form>
<p><a href="/delete-account${id ? `?id=${encodeURIComponent(id)}` : ''}">Start again</a></p>`);
}

export function scheduledPage(deleteOn: string): string {
  return layout(`
<h1>Account disabled</h1>
<p>It will be permanently deleted on <strong>${escapeHtml(deleteOn)}</strong>.</p>
<p>To cancel, contact support before then.</p>`);
}

export function adminPage(): string {
  return layout(`
<h1>Admin account</h1>
<p>Admin accounts can't be deleted here. Ask a super admin to remove it.</p>`);
}
