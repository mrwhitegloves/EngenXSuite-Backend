/* global window, document, location */

// The login of our software links (docs/LINK_LOGIN.md). This function does NOT run on the
// server: its text is sent to the browser by linkGate.service.js, so it must use nothing from
// outside itself. Each software has only this one line, first in its <head>:
//
//   <script src="https://<server>/api/public/link-gate/<key>.js"></script>
//
// Being an ordinary script at the top, it runs before anything of the software does. When a
// sign-in is needed it stops the page there, so the software itself never starts.
// data-skip="/scan/,/other" on the line leaves pages whose path starts so without a login.

/** @param {{ required: boolean, name: string, companyName: string }} config */
export function linkGate(config) {
  const TOKEN = 'linkGateToken';
  const script = document.currentScript;
  const base = script.src.replace(/\.js(\?.*)?$/, '');
  const root = document.documentElement;

  const skipped = (script.dataset.skip || '').split(',').filter(Boolean);
  if (skipped.some((path) => location.pathname.startsWith(path.trim()))) return;

  const readToken = () => {
    try {
      return localStorage.getItem(TOKEN);
    } catch {
      return null; // the browser refuses storage
    }
  };
  const send = (path, body) =>
    window.fetch(base + path, {
      method: 'POST',
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

  // Replaces the whole page. The software's name is put in as text, never as HTML.
  const showPage = (content) => {
    window.stop();
    root.removeAttribute('style');
    root.innerHTML = `<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>
      *{box-sizing:border-box}
      body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px;background:#f4f4f5;color:#18181b;font:16px/1.5 system-ui,sans-serif}
      main{width:100%;max-width:380px;background:#fff;border:1px solid #e4e4e7;border-top:4px solid #ee2140;border-radius:12px;padding:28px}
      h1{font-size:22px;line-height:1.3;margin:4px 0}
      .company{color:#c8102e;font-weight:700}
      .muted{color:#52525b;font-size:14px;margin:0 0 18px}
      label{display:block;font-size:14px;font-weight:600;margin-bottom:14px}
      input{display:block;width:100%;margin-top:4px;padding:10px 12px;border:1px solid #a1a1aa;border-radius:8px;font:inherit;font-weight:400;background:#fff;color:inherit}
      button{width:100%;padding:11px;border:0;border-radius:8px;background:#d81b38;color:#fff;font:inherit;font-weight:600;cursor:pointer}
      button:disabled{opacity:.6}
      input:focus-visible,button:focus-visible{outline:2px solid #ee2140;outline-offset:2px}
      [role=alert]{color:#b91c1c;font-size:14px;margin:0 0 12px}[role=alert]:empty{display:none}
    </style></head><body><main><div class="company"></div><h1></h1>${content}</main></body>`;
    document.title = config.name;
    document.querySelector('.company').textContent = config.companyName;
    document.querySelector('h1').textContent = config.name;
  };

  const showLogin = () => {
    showPage(`<p class="muted">Sign in to open this software.</p><form>
      <label>Login ID<input name="loginId" autocomplete="username" autocapitalize="none" spellcheck="false" required></label>
      <label>Password<input name="password" type="password" autocomplete="current-password" required></label>
      <p role="alert"></p><button>Sign in</button></form>`);
    const form = document.querySelector('form');
    const button = document.querySelector('button');
    const problem = document.querySelector('[role=alert]');
    form.elements.loginId.focus();
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      button.disabled = true;
      problem.textContent = '';
      try {
        const response = await send('/login', {
          loginId: form.elements.loginId.value,
          password: form.elements.password.value,
        });
        const answer = await response.json();
        if (!response.ok) throw new Error(answer.error.message);
        localStorage.setItem(TOKEN, answer.data.token);
        location.reload();
      } catch (error) {
        problem.textContent =
          error instanceof TypeError
            ? 'No connection. Please check the internet and try again.'
            : error.message;
        button.disabled = false;
      }
    });
  };

  const token = readToken();
  if (!config.required) {
    send('/open', { token }).catch(() => {}); // only counted; the software opens as always
    return;
  }
  if (!token) {
    showLogin();
    return;
  }
  // Signed in before: the page stays hidden for the moment the server needs to check the pass.
  root.style.visibility = 'hidden';
  send('/open', { token })
    .then((response) => {
      if (response.ok) {
        root.style.visibility = '';
      } else if (response.status === 401) {
        localStorage.removeItem(TOKEN);
        location.reload();
      } else {
        throw new Error('Not checked');
      }
    })
    .catch(() => {
      showPage(
        '<p class="muted">Your sign-in could not be checked. Please try again in a moment.</p><button>Try again</button>',
      );
      document.querySelector('button').addEventListener('click', () => location.reload());
    });
}
