// Stands in for 1Password's command-line tool. The first argument is a file with made-up logins; tests may change it at any time.
// Understands what tabctl may ask: `item list` and `item get <id>`, as JSON.
import { appendFileSync, readFileSync } from 'node:fs';

interface Login {
  readonly id: string;
  readonly title: string;
  readonly user: string;
  readonly password: string;
  readonly code?: string;
  readonly urls: readonly string[];
}

const [file = '', ...asked] = process.argv.slice(2);
appendFileSync(`${file}.asked`, `${asked.join(' ')}\n`);
// The file is written by the tests, from the same shape.
const logins = JSON.parse(readFileSync(file, 'utf8')) as readonly Login[];
const listed = (l: Login) => ({
  id: l.id,
  title: l.title,
  category: 'LOGIN',
  additional_information: l.user,
  vault: { id: 'v1', name: 'tabctl' },
  urls: l.urls.map((href, i) => ({ href, primary: i === 0 })),
});

if (asked.includes('list')) console.log(JSON.stringify(logins.map(listed)));
else if (asked.includes('get')) {
  const l = logins.find((x) => asked.includes(x.id) || asked.includes(x.title));
  if (!l) {
    console.error(`[ERROR] ${JSON.stringify(asked)} isn't an item in the "tabctl" vault`);
    process.exit(1);
  }
  const fields = [
    { id: 'username', type: 'STRING', purpose: 'USERNAME', label: 'username', value: l.user },
    { id: 'password', type: 'CONCEALED', purpose: 'PASSWORD', label: 'password', value: l.password },
    ...(l.code
      ? [{ id: 'code', type: 'OTP', label: 'one-time password', value: 'otpauth://totp/x', totp: l.code }]
      : []),
  ];
  // A real one takes about a second; the answer must not depend on it being instant.
  setTimeout(() => console.log(JSON.stringify({ ...listed(l), fields })), 150);
} else process.exit(1);
