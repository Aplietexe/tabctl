// Names and passwords that a script sends along for a server that asks for them. From then on they are secrets.
import type { JsonObject } from '../../shared/channel.ts';
import { loginIn } from '../../shared/login-in-address.ts';
import { isObject, objectIn, textIn } from '../messages.ts';

export function credentialsIn(method: string, params: JsonObject): readonly string[] {
  switch (method) {
    case 'Page.navigate':
      return ofAddress(textIn(params, 'url'));
    case 'Network.setExtraHTTPHeaders': {
      const headers = objectIn(params, 'headers');
      return Object.keys(headers).flatMap((name) => ofHeader(name, textIn(headers, name)));
    }
    // With `route.continue`, and `fetch` is a request that Playwright makes by itself.
    case 'Fetch.continueRequest':
    case 'fetch': {
      const { headers } = params;
      const listed = Array.isArray(headers) ? headers.filter(isObject) : [];
      return [
        ...ofAddress(textIn(params, 'url')),
        ...listed.flatMap((one) => ofHeader(textIn(one, 'name'), textIn(one, 'value'))),
      ];
    }
    default:
      return [];
  }
}

const inBase64 = (text: string): string => Buffer.from(text).toString('base64');

function ofAddress(url: string): readonly string[] {
  const login = loginIn(url);
  if (!login) return [];
  const { name, password } = login;
  // Without a password the name is often a key. A server gets both in one.
  return [...(password ? [password] : []), inBase64(`${name}:${password}`)];
}

function ofHeader(name: string, value: string): readonly string[] {
  if (!/^(proxy-)?authorization$/i.test(name)) return [];
  const [, how = '', sent = ''] = /^(\S+)\s+(.+)$/s.exec(value) ?? [];
  if (how.toLowerCase() !== 'basic') return [sent || value];
  return [
    sent,
    Buffer.from(sent, 'base64')
      .toString()
      .replace(/^[^:]*:/, ''),
  ];
}
