// Which of the fields that a page shows are for the user name, the password and the code. Decided from what the page says
// about them. Where that is not clear, nothing is filled in.
import type { Field, Form, Look } from '../../page/login.ts';

export interface Asked {
  readonly user: number | undefined;
  readonly password: number | undefined;
  readonly code: readonly number[];
}

/** What pages call these in the languages that people sign in with most. */
const USER =
  /user|log.?in|sign.?in|e-?mail|account|identif|member|usuario|utente|benutzer|utilisateur|kennung|correo|courriel|cuenta|konto|nutzer/;
const PASSWORD = /passw|\bpwd\b|passphrase|contrase|\bclave\b|senha|mot de passe|kennwort/;
const CODE =
  /\botp|otp\b|totp|\b[2mt]fa\b|one.?time|(verif|auth|security|login|sms).{0,12}(code|c[oó]d|pin)|(code|c[oó]d\w*).{0,16}(verif|segur|sicur|auth)|einmal|passcode|two.?factor|dos pasos/;
/** Enough only where nothing else is asked for: shops have codes too. */
const PERHAPS_CODE = /code|c[oó]dig|codice|\bpin\b|token/;
const OTHER_CODE = /promo|coupon|voucher|discount|gift|zip|post.?code|postal|country|company|captcha|referral|invit/;
const CHARACTER = /digit|character|d[ií]gito|cifra|ziffer|chiffre/;
const NEW = /\bnew|new.?pass|nuev|nuov|\bneu|nouveau|nova|creat|choose|\bset\b/;
const AGAIN = /confirm|repeat|again|re-?type|re-?enter|repet|repit|ripet|conferm|wiederhol|best[aä]tig|verify|retype/;
const SEARCH = /search|busca|cerca\b|suche|recherch|newsletter|subscri|suscri|iscriv|abonn/;
const SIGN_UP = /sign.?up|regist|create.{0,12}account|crear|registr|inscri|join\b/;

const says = (field: Field, token: string): boolean => field.autocomplete.split(/\s+/).includes(token);
const isCode = (field: Field): boolean =>
  says(field, 'one-time-code') ||
  (CODE.test(field.words) && !OTHER_CODE.test(field.words) && !PASSWORD.test(field.words));

type Kind = 'user' | 'password' | 'password again' | 'new password' | 'code' | 'perhaps user' | 'other';

function kindOf(field: Field, form: Form | undefined): Kind {
  if (isCode(field)) return field.isFaint && !says(field, 'one-time-code') ? 'other' : 'code';
  if (field.isFaint) return 'other';
  if (says(field, 'new-password')) return 'new password';
  if (says(field, 'current-password')) return 'password';
  const isPassword = field.type === 'password' || (field.type === 'text' && PASSWORD.test(field.words));
  if (isPassword && !says(field, 'username'))
    return NEW.test(field.words) ? 'new password' : AGAIN.test(field.words) ? 'password again' : 'password';
  if (field.type === 'search' || SEARCH.test(field.words)) return 'other';
  if (says(field, 'username')) return 'user';
  const isSearch = SEARCH.test(form?.words ?? '');
  if (!isSearch && (field.type === 'email' || says(field, 'email') || USER.test(field.words))) return 'user';
  return /^(text|email|tel|number)$/.test(field.type) ? 'perhaps user' : 'other';
}

export function whatIsAsked(look: Look, after: 'nothing' | 'password' = 'nothing'): Asked {
  const kinds = look.fields.map((field) => kindOf(field, look.forms[field.form]));
  const password = passwordIn(look, kinds);
  const code = codeIn(look, kinds, after);
  if (password === undefined) {
    // A page with only a new password makes an account or changes one.
    const user = kinds.includes('new password') || code.length > 0 ? undefined : userAlone(look, kinds);
    return { user, password, code };
  }
  const form = look.fields[password]?.form;
  const inForm = (index: number): boolean => look.fields[index]?.form === form;
  const before = [...kinds.keys()].slice(0, password).reverse();
  const user =
    before.find((index) => inForm(index) && ['user', 'perhaps user'].includes(kinds[index] ?? '')) ??
    before.find((index) => kinds[index] === 'user');
  return { user, password, code: code.filter(inForm) };
}

function passwordIn({ fields, forms }: Look, kinds: readonly Kind[]): number | undefined {
  let best: { readonly index: number; readonly rank: number } | undefined;
  for (const [index, kind] of kinds.entries()) {
    if (kind !== 'password' && kind !== 'password again') continue;
    const field = fields[index];
    const inForm = [...kinds.keys()].filter((other) => fields[other]?.form === field?.form);
    const isCertain = field !== undefined && says(field, 'current-password');
    const others = inForm.filter((other) => other !== index).map((other) => kinds[other]);
    const isNewThere = others.includes('new password');
    // Two passwords and no word about which is which, or one and the same again: that makes an account. A single one to
    // type again is the saved one, before something important. With a new one next to it, so is the first.
    if (!isCertain && others.includes('password')) continue;
    if (!isCertain && !isNewThere && others.includes('password again')) continue;
    if (!isCertain && isNewThere && kind === 'password again') continue;
    const rank =
      (isCertain ? 2 : 0) +
      (inForm.some((other) => other < index && kinds[other] === 'user') ? 1 : 0) -
      (SIGN_UP.test(forms[field?.form ?? -1]?.words ?? '') ? 3 : 0) -
      (isNewThere ? 3 : 0);
    if (!best || rank > best.rank) best = { index, rank };
  }
  return best?.index;
}

function codeIn({ fields }: Look, kinds: readonly Kind[], after: 'nothing' | 'password'): readonly number[] {
  const all = [...fields.entries()];
  const single = all.filter(
    ([index, field]) =>
      field.longest === 1 && !field.isFaint && (kinds[index] !== 'user' || CHARACTER.test(field.words)),
  );
  const boxes =
    single.length > 0 ? single : all.filter(([, field]) => CHARACTER.test(field.words) && field.longest < 0);
  const [firstBox] = boxes;
  const together = boxes.filter(([, field]) => field.form === firstBox?.[1].form);
  if (together.length >= 4 && together.length <= 10) return together.map(([index]) => index);
  const certain = kinds.indexOf('code');
  if (certain >= 0) return [certain];
  if (after === 'nothing' || kinds.includes('password')) return [];
  const perhaps = all.filter(
    ([, { words, type, isFaint }]) =>
      !isFaint && type !== 'search' && PERHAPS_CODE.test(words) && !OTHER_CODE.test(words) && !SEARCH.test(words),
  );
  return perhaps.length === 1 ? perhaps.map(([index]) => index) : [];
}

/** The first step of pages that ask for the password only afterwards. */
function userAlone({ fields, forms }: Look, kinds: readonly Kind[]): number | undefined {
  const rank = (index: number): number => {
    const field = fields[index];
    if (!field || kinds[index] !== 'user' || field.isReadOnly) return -1;
    // Forms to order or to write to someone ask for an address too, but not only for that.
    if (!says(field, 'username') && fields.filter(({ form }) => form === field.form).length > 1) return -1;
    const words = forms[field.form]?.words ?? '';
    return (says(field, 'username') ? 4 : 0) + (USER.test(words) ? 1 : 0) - (SIGN_UP.test(words) ? 2 : 0);
  };
  const ranks = [...kinds.keys()].map((index) => ({ index, rank: rank(index) }));
  const best = ranks.reduce((one, other) => (other.rank > one.rank ? other : one), { index: -1, rank: -1 });
  return best.index < 0 ? undefined : best.index;
}
