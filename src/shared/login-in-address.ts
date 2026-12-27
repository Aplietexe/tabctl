// `https://name:password@host/`. An agent may open such an address, but nothing that is kept or said repeats what stands
// before the host. Whether anybody called it a password does not matter.

const LOGIN = /\b([a-z][a-z\d+.-]*:\/\/)[^\s/?#"'<>\\]*@/gi;

export const withoutLogin = (text: string): string => text.replace(LOGIN, '$1');

export function loginIn(address: string): { readonly name: string; readonly password: string } | undefined {
  const { username = '', password = '' } = URL.parse(address) ?? {};
  return username || password ? { name: decoded(username), password: decoded(password) } : undefined;
}

/** A % that begins no character stays, and the rest is read all the same. */
const decoded = (text: string): string =>
  text.replace(/(?:%[\da-f]{2})+/gi, (some) => {
    try {
      return decodeURIComponent(some);
    } catch {
      return some;
    }
  });
