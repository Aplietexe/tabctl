export type BrowserKind = 'chrome' | 'vivaldi';
/**
 * The browser's own number of a tab. It counts on after a restart, but a browser that was killed right after its start
 * can give the same numbers again. So what is kept about one also says in which run of the browser that was.
 */
export type TabId = number & { readonly __tab: never };
export type JobId = string & { readonly __job: never };
export type ProfileId = string & { readonly __profile: never };

export interface Place {
  readonly machine?: string;
  readonly browser?: BrowserKind;
  readonly profile?: string;
}
