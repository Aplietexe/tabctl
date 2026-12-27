import { withoutLogin } from '../shared/login-in-address.ts';
import type { TabId } from '../shared/names.ts';
import type { Secrets } from '../shared/secrets.ts';

interface Knows {
  readonly secrets: Secrets;
  readonly isSecret: (tab: TabId) => boolean;
}
export interface KnowsPages extends Knows {
  readonly isSecretPage: (address: string) => boolean;
}

export const sayer = ({ secrets, isSecret }: Knows, tab: TabId): ((text: string) => string) | undefined =>
  isSecret(tab) ? undefined : (text) => secrets.clean(withoutLogin(text), [tab]);
